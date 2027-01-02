// テナント管理者が使う、ユーザーの管理の入出力(docs/design/detail/user-admin.md 3 章)
import { z } from 'zod';
import { LoginId } from './auth.ts';
import { Cursor, PageLimit } from './common/cursor.ts';
import { InstantString } from './common/datetime.ts';
import { Email } from './common/email.ts';
import { assignableRoles } from './common/permission.ts';
import { PhoneNumber } from './common/phone.ts';
import { SearchText } from './common/search.ts';
import { nullIfEmpty, requiredLine } from './common/text.ts';

export const userStatuses = ['invited', 'active', 'disabled'] as const;
export type UserStatus = (typeof userStatuses)[number];

/** DB の integer に入る値 */
const version = z.int32().positive();

export const UserListQuery = z.strictObject({
  q: SearchText.optional(),
  status: z.enum(userStatuses).optional(),
  limit: PageLimit,
  cursor: Cursor.optional(),
});
export type UserListQuery = z.infer<typeof UserListQuery>;

export const CreateUserInput = z.strictObject({
  loginId: LoginId,
  displayName: requiredLine(100),
  email: Email,
  phoneNumber: nullIfEmpty(PhoneNumber).optional(),
});
export type CreateUserInput = z.infer<typeof CreateUserInput>;

/** 省いた項目は変えない。phoneNumber の null と空は、消す */
export const UpdateUserInput = z.strictObject({
  version,
  displayName: requiredLine(100).optional(),
  email: Email.optional(),
  phoneNumber: nullIfEmpty(PhoneNumber).optional(),
});
export type UpdateUserInput = z.infer<typeof UpdateUserInput>;

export const ChangeUserStatusInput = z.strictObject({ version });
export type ChangeUserStatusInput = z.infer<typeof ChangeUserStatusInput>;

export const UserOutput = z.object({
  id: z.uuid(),
  loginId: z.string(),
  displayName: z.string(),
  email: z.string(),
  phoneNumber: z.string().nullable(),
  status: z.enum(userStatuses),
  roles: z.array(z.enum(assignableRoles)),
  /** 同じメールアドレスの、無効でない人がほかにいる */
  sharesEmail: z.boolean(),
  createdAt: InstantString,
  version: z.int().positive(),
});
export type UserOutput = z.infer<typeof UserOutput>;

export const UserListOutput = z.object({
  items: z.array(UserOutput),
  nextCursor: z.string().nullable(),
});
export type UserListOutput = z.infer<typeof UserListOutput>;

export const PasswordLinkOutput = z.object({});

export const userErrorMessages = {
  login_id_taken: 'このログイン ID は使われています',
} as const satisfies Record<string, string>;
