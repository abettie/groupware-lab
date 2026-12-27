// システム管理者が読む、共通 DB の監査ログ
import { z } from 'zod';
import { Cursor, PageLimit } from './common/cursor.ts';
import { InstantString } from './common/datetime.ts';

export const SystemAuditQuery = z.strictObject({ limit: PageLimit, cursor: Cursor.optional() });
export type SystemAuditQuery = z.infer<typeof SystemAuditQuery>;

// 監査ログの部品(common/audit.ts)が作る値だけを通す
const Value = z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(z.string())]);
const DetailValue = z.union([Value, z.strictObject({ before: Value, after: Value })]);

export const SystemAuditLog = z.object({
  id: z.uuid(),
  occurredAt: InstantString,
  actorType: z.enum(['system_admin', 'system', 'ops', 'anonymous']),
  actorLoginId: z.string().nullable(),
  action: z.string(),
  targetType: z.string().nullable(),
  targetId: z.uuid().nullable(),
  /** テナントならコード、システム管理者ならログイン ID */
  targetLabel: z.string().nullable(),
  detail: z.record(z.string(), DetailValue),
  ipAddress: z.string().nullable(),
});
export type SystemAuditLog = z.infer<typeof SystemAuditLog>;

export const SystemAuditListOutput = z.object({
  items: z.array(SystemAuditLog),
  nextCursor: z.string().nullable(),
});
export type SystemAuditListOutput = z.infer<typeof SystemAuditListOutput>;
