import { z } from 'zod';
import { LoginId, PasswordInput, RawPassword, TenantCode } from './auth.ts';

const MIN_LENGTH = 15;
const MAX_LENGTH = 128;

/**
 * 新しく設定するパスワード。空白は除かず、表し方の違いだけをそろえる。
 * 文字数は code point で数える。max は defineRoute の検査のためで、128 文字の絵文字も通る大きさ
 */
export const NewPassword = RawPassword.superRefine((value, ctx) => {
  const { length } = Array.from(value);
  const common = { origin: 'string', inclusive: true, input: value } as const;
  if (length < MIN_LENGTH) {
    ctx.addIssue({ code: 'too_small', minimum: MIN_LENGTH, ...common });
  }
  if (length > MAX_LENGTH) {
    ctx.addIssue({ code: 'too_big', maximum: MAX_LENGTH, ...common });
  }
}).max(256);

export const RequestPasswordResetInput = z.strictObject({
  tenantCode: TenantCode,
  loginId: LoginId,
});
export type RequestPasswordResetInput = z.infer<typeof RequestPasswordResetInput>;

export const RequestPasswordResetOutput = z.strictObject({});

/** メールのリンクの値(256 bit の base64url) */
export const PasswordLinkToken = z
  .string()
  .max(43)
  .regex(/^[A-Za-z0-9_-]{43}$/);

export const SetPasswordInput = z.strictObject({
  tenantCode: TenantCode,
  token: PasswordLinkToken,
  newPassword: NewPassword,
});
export type SetPasswordInput = z.infer<typeof SetPasswordInput>;

export const ChangePasswordInput = z.strictObject({
  currentPassword: PasswordInput,
  newPassword: NewPassword,
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInput>;

export const passwordErrorMessages = {
  password_link_invalid:
    'このリンクは使えません。期限が切れたか、すでに使われています。もう一度申請してください',
  current_password_incorrect: '現在のパスワードが違います',
  password_not_allowed: '推測されやすいパスワードです。別のパスワードにしてください',
} as const satisfies Record<string, string>;
