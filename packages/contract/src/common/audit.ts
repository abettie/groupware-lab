// 監査ログの操作の一覧(docs/design/auth-and-permissions.md 7 章)。記録できる項目を許可制にする
import { z } from 'zod';
import { InstantString } from './datetime.ts';
import { sensitiveName } from './sensitive.ts';

declare const auditBrand: unique symbol;

/** auditField で作った schema だけがこの型になる */
export type AuditField = z.ZodType & { readonly [auditBrand]: true };

const field = <S extends z.ZodType>(schema: S) => schema as S & AuditField;

export const auditField = {
  id: () => field(z.uuid()),
  ids: () => field(z.array(z.uuid()).max(1000)),
  flag: () => field(z.boolean()),
  count: () => field(z.int().min(0)),
  instant: () => field(InstantString),
  oneOf: <const V extends readonly [string, ...string[]]>(values: V) => field(z.enum(values)),
  listOf: <const V extends readonly [string, ...string[]]>(values: V) =>
    field(z.array(z.enum(values)).max(values.length)),
  /** 人、組織、設備などの名前、ログイン ID、メールアドレス用。自由な文章には使わない */
  name: () =>
    field(
      z
        .string()
        .min(1)
        .max(254)
        .regex(/^[^\p{Cc}\u2028\u2029]*$/u),
    ),
  change: <F extends AuditField>(value: F) =>
    field(z.strictObject({ before: value.nullable(), after: value.nullable() })),
  /** 変更しなかった項目を省けるようにする */
  optional: <F extends AuditField>(value: F) => field(value.optional()),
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
    for (const key of Object.keys(fields)) {
      if (sensitiveName.test(key)) {
        throw new Error(`監査ログに残せない名前の項目です: ${name} ${key}`);
      }
    }
  }
  return actions;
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

/** DB の user_roles に保存するロール。member は全員なので保存しない */
const roles = ['announcer', 'tenant_admin'] as const;

const loginFailureReasons = ['invalid_credentials', 'user_disabled', 'rate_limited'] as const;

/** テナント DB の監査ログ */
export const tenantAuditActions = defineAuditActions({
  'auth.login_succeeded': { label: 'ログイン', target: 'user', fields: {} },
  'auth.login_failed': {
    label: 'ログインの失敗',
    target: 'user',
    targetOptional: true,
    fields: { reason: auditField.oneOf(loginFailureReasons) },
  },
  'user.role_changed': {
    label: 'ロールの変更',
    target: 'user',
    fields: { roles: auditField.change(auditField.listOf(roles)) },
  },
});

/** 共通 DB の監査ログ */
export const controlAuditActions = defineAuditActions({
  'system_auth.login_succeeded': {
    label: 'システム管理者のログイン',
    target: 'system_admin',
    fields: {},
  },
  'system_auth.login_failed': {
    label: 'システム管理者のログインの失敗',
    target: 'system_admin',
    targetOptional: true,
    fields: { reason: auditField.oneOf(loginFailureReasons) },
  },
  'tenant.suspended': { label: 'テナントの停止', target: 'tenant', fields: {} },
  'tenant.resumed': { label: 'テナントの再開', target: 'tenant', fields: {} },
});

export type AuditActionName = keyof typeof tenantAuditActions | keyof typeof controlAuditActions;
