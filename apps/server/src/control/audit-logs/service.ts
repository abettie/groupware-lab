// 共通 DB の監査ログの一覧
import { InstantString } from '@groupware-lab/contract/common/datetime';
import type { SystemAuditListOutput, SystemAuditQuery } from '@groupware-lab/contract/system-audit';
import { and, desc, eq, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { controlAuditLogs as logs } from '../../platform/audit/control-schema.ts';
import { systemAdmins } from '../../platform/auth/system/control-schema.ts';
import { decodeCursor, encodeCursor } from '../../platform/http/index.ts';
import { tenants } from '../../platform/tenant/control-schema.ts';
import type { SystemContext } from '../../platform/tenant/index.ts';

/** 並びに使う値 */
const Position = z.strictObject({
  // 0000 年は DB が受け付けない
  occurredAt: InstantString.refine((value) => !value.startsWith('0000')),
  id: z.uuid(),
});

const actors = alias(systemAdmins, 'actors');
const targetAdmins = alias(systemAdmins, 'target_admins');

export async function listAuditLogs(
  ctx: SystemContext,
  { limit, cursor }: SystemAuditQuery,
): Promise<SystemAuditListOutput> {
  const after = cursor === undefined ? undefined : decodeCursor(Position, cursor);
  const rows = await ctx.control
    .select({
      id: logs.id,
      occurredAt: logs.occurredAt,
      actorType: logs.actorType,
      actorLoginId: actors.loginId,
      action: logs.action,
      targetType: logs.targetType,
      targetId: logs.targetId,
      tenantCode: tenants.code,
      adminLoginId: targetAdmins.loginId,
      detail: logs.detail,
      ipAddress: logs.ipAddress,
    })
    .from(logs)
    .leftJoin(actors, and(eq(logs.actorType, 'system_admin'), eq(actors.id, logs.actorId)))
    .leftJoin(tenants, and(eq(logs.targetType, 'tenant'), eq(tenants.id, logs.targetId)))
    .leftJoin(
      targetAdmins,
      and(eq(logs.targetType, 'system_admin'), eq(targetAdmins.id, logs.targetId)),
    )
    .where(
      after &&
        sql`(${logs.occurredAt}, ${logs.id}) < (${after.occurredAt}::timestamptz, ${after.id}::uuid)`,
    )
    .orderBy(desc(logs.occurredAt), desc(logs.id))
    // 続きがあるかを知るために、1 件多く読む
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(({ tenantCode, adminLoginId, occurredAt, detail, ...row }) => ({
      ...row,
      occurredAt: occurredAt.toISOString(),
      targetLabel: tenantCode ?? adminLoginId,
      // 中身は、応答の schema が確かめる
      detail: detail as SystemAuditListOutput['items'][number]['detail'],
    })),
    nextCursor:
      rows.length > limit && last
        ? encodeCursor({ occurredAt: last.occurredAt.toISOString(), id: last.id })
        : null,
  };
}
