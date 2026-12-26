// Zod の schema をたどる。defineRoute の検査と、分離テストが同じ結果を使う
import type { z } from 'zod';

export interface UnionBranch {
  /** union がある場所 */
  readonly path: readonly string[];
  readonly option: z.core.$ZodType;
  /** 何番目の選択肢か(1 始まり) */
  readonly index: number;
  /** その union のすべての選択肢 */
  readonly options: readonly z.core.$ZodType[];
}

export interface SchemaField {
  /** 配列と tuple の要素は '[]' */
  readonly path: readonly string[];
  readonly kind: 'uuid' | 'string' | 'other';
  /** string の長さに上限があるか、形式で長さが決まる */
  readonly bounded: boolean;
  /** この項目に届くまでに通る union の分岐 */
  readonly branches: readonly UnionBranch[];
}

const uuidFormats = new Set(['uuid', 'guid']);
const fixedLengthFormats = new Set([...uuidFormats, 'date']);
const lengthChecks = new Set(['max_length', 'length_equals']);

type Def = z.core.$ZodTypes['_zod']['def'];

const defOf = (schema: z.core.$ZodType): Def => (schema as z.core.$ZodTypes)._zod.def;

const hasLengthLimit = (def: Def) =>
  (def.checks ?? []).some((check) => lengthChecks.has(check._zod.def.check));

function formatsOf(def: Def): string[] {
  return [def, ...(def.checks ?? []).map((check) => check._zod.def)].flatMap((d) =>
    'format' in d && typeof d.format === 'string' ? [d.format] : [],
  );
}

/** 日時は、秒の小数の桁数を指定しないと、長さに上限がない */
const hasFixedPrecision = (def: Def) =>
  [def, ...(def.checks ?? []).map((check) => check._zod.def)].some(
    (d) => 'format' in d && d.format === 'datetime' && 'precision' in d && d.precision !== null,
  );

function failure(subject: string, path: readonly string[], reason: string): Error {
  return new Error(`${subject} の schema の ${path.join('.') || '(最上位)'} ${reason}`);
}

/**
 * request の schema の末端の項目を返す。同じ path が、union などで複数回現れることがある。
 * 未知の項目を通す object、上限のない配列、中身を判定できない schema は throw する。
 */
export function schemaFields(schema: z.core.$ZodType): SchemaField[] {
  const ancestors = new Set<z.core.$ZodType>();

  const visit = (
    node: z.core.$ZodType,
    path: readonly string[],
    branches: readonly UnionBranch[],
  ): SchemaField[] => {
    const reject = (reason: string): never => {
      throw failure('request', path, reason);
    };
    const leaf = (kind: SchemaField['kind'], bounded = true): SchemaField[] => [
      { path, kind, bounded, branches },
    ];
    const child = (next: z.core.$ZodType, key?: string) =>
      visit(next, key === undefined ? path : [...path, key], branches);

    const walk = (def: Def): SchemaField[] => {
      switch (def.type) {
        case 'object':
          if (def.catchall?._zod.def.type !== 'never') {
            reject('が未知の項目を通します。z.strictObject を使ってください');
          }
          return Object.entries(def.shape).flatMap(([key, value]) => child(value, key));
        case 'array':
          if (!hasLengthLimit(def)) reject('の配列に .max() がありません');
          return child(def.element, '[]');
        case 'tuple':
          if (def.rest && !hasLengthLimit(def)) reject('の配列に .max() がありません');
          return [...def.items, ...(def.rest ? [def.rest] : [])].flatMap((item) =>
            child(item, '[]'),
          );
        case 'union':
          return def.options.flatMap((option, i) => {
            const branch = { path, option, index: i + 1, options: def.options };
            return visit(option, path, [...branches, branch]);
          });
        case 'optional':
        case 'nullable':
        case 'nonoptional':
        case 'default':
        case 'prefault':
        case 'readonly':
          return child(def.innerType);
        case 'pipe': {
          // 変換の結果は検査できないが、入力は in で検査している
          const out = def.out._zod.def.type === 'transform' ? [] : child(def.out);
          // 空を null にする部品のように、長さは変換の後で検査することがある
          const limited = (field: SchemaField) =>
            out.some((o) => o.kind !== 'other' && o.bounded && o.path.join() === field.path.join());
          return [...child(def.in).map((f) => (limited(f) ? { ...f, bounded: true } : f)), ...out];
        }
        case 'string': {
          const formats = formatsOf(def);
          return leaf(
            formats.some((f) => uuidFormats.has(f)) ? 'uuid' : 'string',
            hasLengthLimit(def) ||
              hasFixedPrecision(def) ||
              formats.some((f) => fixedLengthFormats.has(f)),
          );
        }
        case 'number':
        case 'boolean':
        case 'bigint':
        case 'date':
        case 'literal':
        case 'enum':
        case 'null':
        case 'never':
          return leaf('other');
        default:
          return reject(`の ${def.type} は、未知の項目を拒否できるか判定できないため使えません`);
      }
    };

    if (ancestors.has(node)) reject('が再帰しています');
    ancestors.add(node);
    const fields = walk(defOf(node));
    ancestors.delete(node);
    return fields;
  };

  return visit(schema, [], []);
}

/** 応答の schema が、定義にない値を通さないことを確かめる。通すものは throw する */
export function checkResponseSchema(schema: z.core.$ZodType): void {
  const ancestors = new Set<z.core.$ZodType>();

  const visit = (node: z.core.$ZodType, path: readonly string[]): void => {
    const reject = (reason: string): never => {
      throw failure('response', path, reason);
    };
    const def = defOf(node);
    if (ancestors.has(node)) reject('が再帰しています');
    ancestors.add(node);
    switch (def.type) {
      case 'object':
        // z.object は未知の項目を落とし、strictObject は error にする。ほかは通してしまう
        if (def.catchall && def.catchall._zod.def.type !== 'never') {
          reject('が未知の項目を通します');
        }
        for (const [key, value] of Object.entries(def.shape)) visit(value, [...path, key]);
        break;
      case 'array':
        visit(def.element, [...path, '[]']);
        break;
      case 'tuple':
        for (const item of def.items) visit(item, [...path, '[]']);
        if (def.rest) visit(def.rest, [...path, '[]']);
        break;
      case 'record':
        visit(def.valueType, [...path, '{}']);
        break;
      case 'union':
        for (const option of def.options) visit(option, path);
        break;
      case 'intersection':
        visit(def.left, path);
        visit(def.right, path);
        break;
      case 'optional':
      case 'nullable':
      case 'nonoptional':
      case 'default':
      case 'prefault':
      case 'readonly':
      case 'catch':
        visit(def.innerType, path);
        break;
      case 'pipe':
        visit(def.in, path);
        if (def.out._zod.def.type !== 'transform') visit(def.out, path);
        break;
      case 'string':
      case 'number':
      case 'boolean':
      case 'bigint':
      case 'date':
      case 'literal':
      case 'enum':
      case 'null':
      case 'undefined':
      case 'void':
      case 'never':
      case 'template_literal':
        break;
      default:
        reject(`の ${def.type} は、定義にない値を通すため使えません`);
    }
    ancestors.delete(node);
  };

  visit(schema, []);
}
