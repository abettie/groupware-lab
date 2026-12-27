import { z } from 'zod';
import { permissions } from './common/permission.ts';

/** 大文字は小文字にそろえる。形式は秘密ではないので、違えば 400 にする */
export const TenantCode = z
  .string()
  .trim()
  .toLowerCase()
  .max(32)
  .regex(/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/);

export const LoginId = z
  .string()
  .trim()
  .toLowerCase()
  .max(64)
  .regex(/^[a-z0-9._-]{3,64}$/);

/**
 * 正規化する前の長さの上限。NFC の 1 文字(code point)は、分解した形で最大 4 文字なので、
 * 正規化の後に 256 以下になる値は、必ず 1024 以下になる
 */
const MAX_RAW_PASSWORD_LENGTH = 1024;

/** 空白は除かず、同じ文字の表し方の違いだけをそろえる。長さの上限を先に確かめる */
export const RawPassword = z
  .string()
  .max(MAX_RAW_PASSWORD_LENGTH, { abort: true })
  .normalize('NFC');

/**
 * ログインで入力されたパスワード。空白は除かず、同じ文字の表し方の違いだけをそろえる。
 * 設定できる長さより広く受け付け、短い値も「一致しない」として扱う
 */
export const PasswordInput = RawPassword.min(1).max(256);

export const LoginInput = z.strictObject({
  tenantCode: TenantCode,
  loginId: LoginId,
  password: PasswordInput,
});
export type LoginInput = z.infer<typeof LoginInput>;

/** ログイン中の人と、そのテナント。画面の表示と、メニューの出し分けに使う */
export const MeOutput = z.object({
  user: z.object({ id: z.uuid(), loginId: z.string(), displayName: z.string() }),
  tenant: z.object({ code: z.string(), name: z.string() }),
  permissions: z.array(z.enum(permissions)),
});
export type MeOutput = z.infer<typeof MeOutput>;
