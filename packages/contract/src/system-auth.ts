import { z } from 'zod';
import { LoginId, PasswordInput } from './auth.ts';
import { NewPassword, PasswordLinkToken } from './password.ts';

export const SystemLoginInput = z.strictObject({
  loginId: LoginId,
  password: PasswordInput,
});
export type SystemLoginInput = z.infer<typeof SystemLoginInput>;

export const SystemMeOutput = z.object({ loginId: z.string() });
export type SystemMeOutput = z.infer<typeof SystemMeOutput>;

export const SetSystemPasswordInput = z.strictObject({
  token: PasswordLinkToken,
  newPassword: NewPassword,
});
export type SetSystemPasswordInput = z.infer<typeof SetSystemPasswordInput>;
