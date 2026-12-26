// 監査ログの操作を定義する部品。記録できる項目を許可制にする。操作の一覧は ../audit/
import { z } from 'zod';
import { DateString, InstantString, MonthString } from './datetime.ts';
import { sensitiveName } from './sensitive.ts';

declare const auditBrand: unique symbol;

/** auditField で作った schema だけがこの型になる */
export type AuditField = z.ZodType & { readonly [auditBrand]: true };

const field = <S extends z.ZodType>(schema: S) => schema as S & AuditField;

/** 利用者が入力した文字が入る schema。項目の名前を調べる */
const freeText = new WeakSet<z.ZodType>();

/** 中の部品が文字を持つなら、包んだ後も同じに扱う */
function wrapping<S extends z.ZodType>(inner: AuditField, schema: S) {
  if (freeText.has(inner)) freeText.add(schema);
  return field(schema);
}

function nameField() {
  const schema = z
    .string()
    .min(1)
    .max(254)
    // 制御文字、改行、単独の surrogate、表示の向きを変える文字は入れない
    .regex(/^[^\p{Cc}\p{Cs}\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069]*$/u);
  freeText.add(schema);
  return field(schema);
}

export const auditField = {
  id: () => field(z.uuid()),
  ids: () => field(z.array(z.uuid()).max(1000)),
  flag: () => field(z.boolean()),
  count: () => field(z.int().min(0)),
  instant: () => field(InstantString),
  date: () => field(DateString),
  month: () => field(MonthString),
  oneOf: <const V extends readonly [string, ...string[]]>(values: V) => field(z.enum(values)),
  listOf: <const V extends readonly [string, ...string[]]>(values: V) =>
    field(z.array(z.enum(values)).max(values.length)),
  /** 人、組織、設備などの名前、ログイン ID、メールアドレス用。自由な文章には使わない */
  name: nameField,
  change: <F extends AuditField>(value: F) =>
    wrapping(value, z.strictObject({ before: value.nullable(), after: value.nullable() })),
  /** 変更しなかった項目を省けるようにする */
  optional: <F extends AuditField>(value: F) => wrapping(value, value.optional()),
};

export interface AuditAction {
  readonly label: string;
  /** 対象の種類。対象がない操作は null */
  readonly target: string | null;
  /** 対象の ID が分からないことがある */
  readonly targetOptional?: true;
  readonly fields: Readonly<Record<string, AuditField>>;
}

export type AuditActions = Readonly<Record<string, AuditAction>>;

export function defineAuditActions<const T extends AuditActions>(actions: T): T {
  for (const [name, { target, fields }] of Object.entries(actions)) {
    if (!/^[a-z][a-z_]*\.[a-z][a-z_]*$/.test(name)) {
      throw new Error(`監査ログの操作名の形式が違います: ${name}`);
    }
    if (target !== null && !/^[a-z][a-z_]*$/.test(target)) {
      throw new Error(`監査ログの対象の形式が違います: ${name}`);
    }
    for (const [key, schema] of Object.entries(fields)) {
      // ID、数、選択肢などは、名前が何でも秘密の値が入らない
      if (freeText.has(schema) && sensitiveName.test(key)) {
        throw new Error(`監査ログに残せない名前の項目です: ${name} ${key}`);
      }
    }
  }
  return actions;
}

type Merged<T extends readonly AuditActions[]> = T extends readonly [
  infer Head extends AuditActions,
  ...infer Rest extends readonly AuditActions[],
]
  ? Head & Merged<Rest>
  : unknown;

/** 機能ごとの一覧を 1 つにする。同じ操作名は、上書きせずに throw する */
export function mergeAuditActions<const T extends readonly AuditActions[]>(...parts: T): Merged<T> {
  const merged = new Map<string, AuditAction>();
  for (const [name, action] of parts.flatMap((part) => Object.entries(part))) {
    if (merged.has(name)) throw new Error(`監査ログの操作名が重複しています: ${name}`);
    merged.set(name, action);
  }
  return Object.fromEntries(merged) as Merged<T>;
}

/** 1 件の対象の ID と詳細を検証する schema */
export function auditEntrySchema({ target, targetOptional, fields }: AuditAction) {
  const detail = z.strictObject(fields);
  return z.strictObject({
    ...(target !== null && { targetId: targetOptional ? z.uuid().nullable() : z.uuid() }),
    detail: Object.keys(fields).length === 0 ? detail.default({}) : detail,
  });
}

type TargetPart<A extends AuditAction> = A['target'] extends null
  ? { readonly targetId?: never }
  : A extends { readonly targetOptional: true }
    ? { readonly targetId: string | null }
    : { readonly targetId: string };

type DetailPart<F extends AuditAction['fields']> = keyof F extends never
  ? { readonly detail?: Record<string, never> }
  : { readonly detail: z.input<z.ZodObject<F, z.core.$strict>> };

/** 操作ごとの判別 union */
export type AuditEntry<T extends AuditActions> = {
  [K in keyof T & string]: { readonly action: K } & TargetPart<T[K]> & DetailPart<T[K]['fields']>;
}[keyof T & string];
