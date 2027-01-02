// テナント DB の監査ログを、処理の中で読む。閲覧の画面のための一覧ではない
import type { tenantAuditActions } from '@groupware-lab/contract/audit';
import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import type { TenantDb, TenantTx } from '../db/index.ts';
import { auditLogs } from './schema.ts';

type ActionName = keyof typeof tenantAuditActions;

/** since より後の記録の時刻を、新しい順に limit 件まで返す。回数の制限に使う */
export async function recentAuditTimes(
  tx: TenantTx,
  {
    actions,
    targetId,
    since,
    limit,
  }: {
    actions: readonly ActionName[];
    targetId?: string | undefined;
    since: Date;
    limit: number;
  },
): Promise<Date[]> {
  const rows = await tx
    .select({ occurredAt: auditLogs.occurredAt })
    .from(auditLogs)
    .where(
      and(
        gt(auditLogs.occurredAt, since),
        inArray(auditLogs.action, [...actions]),
        targetId === undefined ? undefined : eq(auditLogs.targetId, targetId),
      ),
    )
    .orderBy(desc(auditLogs.occurredAt))
    .limit(limit);
  return rows.map(({ occurredAt }) => occurredAt);
}

/** ID と操作名が合う 1 件の detail。中身は呼ぶ側が検証する */
export async function findAuditDetail(
  db: TenantDb | TenantTx,
  id: string,
  action: ActionName,
): Promise<unknown> {
  const [row] = await db
    .select({ detail: auditLogs.detail })
    .from(auditLogs)
    .where(and(eq(auditLogs.id, id), eq(auditLogs.action, action)));
  return row?.detail;
}
