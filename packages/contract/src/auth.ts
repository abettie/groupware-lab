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
 * ログインで入力されたパスワード。空白は除かず、同じ文字の表し方の違いだけをそろえる。
 * 設定できる長さより広く受け付け、短い値も「一致しない」として扱う
 */
export const PasswordInput = z.string().normalize('NFC').min(1).max(256);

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
