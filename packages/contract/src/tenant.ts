// システム管理者が使う、テナントの管理の入出力(docs/design/detail/tenant-admin.md 5 章)
import { z } from 'zod';
import { LoginId, TenantCode } from './auth.ts';
import { InstantString } from './common/datetime.ts';
import { Email } from './common/email.ts';
import { requiredLine } from './common/text.ts';

export const tenantStatuses = ['provisioning', 'active', 'suspended'] as const;

/** 最初のテナント管理者。共通 DB に一時的に保存し、ops が読むときも検証し直す */
export const InitialAdmin = z.strictObject({
  displayName: requiredLine(100),
  loginId: LoginId,
  email: Email,
});
export type InitialAdmin = z.infer<typeof InitialAdmin>;

export const CreateTenantInput = z.strictObject({
  code: TenantCode,
  name: requiredLine(100),
  initialAdmin: InitialAdmin,
});
export type CreateTenantInput = z.infer<typeof CreateTenantInput>;

/** 最初の管理者の情報は、返さない */
export const TenantOutput = z.object({
  id: z.uuid(),
  code: z.string(),
  name: z.string(),
  status: z.enum(tenantStatuses),
  createdAt: InstantString,
  version: z.int().positive(),
});
export type TenantOutput = z.infer<typeof TenantOutput>;

export const TenantListOutput = z.object({ items: z.array(TenantOutput), nextCursor: z.null() });
export type TenantListOutput = z.infer<typeof TenantListOutput>;

export const ChangeTenantStatusInput = z.strictObject({
  // DB の integer を超える値は、DB の error にせず 400 にする
  version: z.int32().positive(),
});
export type ChangeTenantStatusInput = z.infer<typeof ChangeTenantStatusInput>;

export const tenantErrorMessages = {
  tenant_code_taken: 'このテナントコードは、すでに使われています',
} as const satisfies Record<string, string>;
