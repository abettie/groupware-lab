// request の Zod の schema をたどる。defineRoute の検査と、分離テストが同じ結果を使う
import type { z } from 'zod';

export interface SchemaField {
  /** 配列と tuple の要素は '[]' */
  readonly path: readonly string[];
  readonly kind: 'uuid' | 'string' | 'other';
}

const uuidFormats = new Set(['uuid', 'guid']);

function formatOf(def: object): unknown {
  return 'format' in def ? def.format : undefined;
}

/**
 * 末端の項目を返す。同じ path が、union などで複数回現れることがある。
 * 未知の項目を通す object と、中身を判定できない schema は throw する。
 */
export function schemaFields(schema: z.core.$ZodType): SchemaField[] {
  const fields: SchemaField[] = [];
  const ancestors = new Set<z.core.$ZodType>();

  const visit = (node: z.core.$ZodType, path: readonly string[]) => {
    const reject = (reason: string): never => {
      throw new Error(`request の schema の ${path.join('.') || '(最上位)'} ${reason}`);
    };
    if (ancestors.has(node)) reject('が再帰しています');
    ancestors.add(node);
    const { def } = (node as z.core.$ZodTypes)._zod;
    switch (def.type) {
      case 'object':
        if (def.catchall?._zod.def.type !== 'never') {
          reject('が未知の項目を通します。z.strictObject を使ってください');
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
      case 'union':
        for (const option of def.options) visit(option, path);
        break;
      case 'optional':
      case 'nullable':
      case 'nonoptional':
      case 'default':
      case 'prefault':
      case 'readonly':
        visit(def.innerType, path);
        break;
      case 'pipe':
        visit(def.in, path);
        // 変換の結果は検査できないが、入力は in で検査している
        if (def.out._zod.def.type !== 'transform') visit(def.out, path);
        break;
      case 'string': {
        const formats = [def, ...(def.checks ?? []).map((check) => check._zod.def)].map(formatOf);
        const uuid = formats.some((f) => typeof f === 'string' && uuidFormats.has(f));
        fields.push({ path, kind: uuid ? 'uuid' : 'string' });
        break;
      }
      case 'number':
      case 'boolean':
      case 'bigint':
      case 'date':
      case 'literal':
      case 'enum':
      case 'null':
      case 'never':
      case 'template_literal':
        fields.push({ path, kind: 'other' });
        break;
      default:
        reject(`の ${def.type} は、未知の項目を拒否できるか判定できないため使えません`);
    }
    ancestors.delete(node);
  };

  visit(schema, []);
  return fields;
}
