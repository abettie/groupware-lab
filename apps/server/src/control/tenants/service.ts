// テナントの一覧、作成、停止、再開(docs/design/detail/tenant-admin.md 5、8 章)。
// テナントの DB には接続しない
import type {
  CreateTenantInput,
  TenantListOutput,
  TenantOutput,
} from '@groupware-lab/contract/tenant';
import { and, asc, eq, sql } from 'drizzle-orm';
import { recordControlAudit } from '../../platform/audit/index.ts';
import { AppError, convertViolation } from '../../platform/http/index.ts';
import { enqueueControl } from '../../platform/jobs/index.ts';
import { tenants } from '../../platform/tenant/control-schema.ts';
import type { SystemContext } from '../../platform/tenant/index.ts';
import { requestProvisioningJob } from './job-types.ts';

/** 返す列。initial_admin は読まない */
const columns = {
  id: tenants.id,
  code: tenants.code,
  name: tenants.name,
  status: tenants.status,
  createdAt: tenants.createdAt,
  version: tenants.version,
};

type Row = Pick<typeof tenants.$inferSelect, keyof typeof columns>;

const toOutput = (row: Row): TenantOutput => ({ ...row, createdAt: row.createdAt.toISOString() });

export async function listTenants(ctx: SystemContext): Promise<TenantListOutput> {
  const rows = await ctx.control.select(columns).from(tenants).orderBy(asc(tenants.code));
  return { items: rows.map(toOutput), nextCursor: null };
}

/** 作成待ちで登録する。DB の作成と最初の管理者の登録は、ops の provision が行う */
export async function createTenant(
  ctx: SystemContext,
  { code, name, initialAdmin }: CreateTenantInput,
): Promise<TenantOutput> {
  const created = await convertViolation({ tenants_code_uq: 'tenant_code_taken' }, () =>
    ctx.control.transaction(async (tx) => {
      const [row] = await tx
        .insert(tenants)
        .values({ code, name, initialAdmin, createdAt: ctx.now, updatedAt: ctx.now })
        .returning(columns);
      if (!row) throw new Error('テナントを登録できません');
      await recordControlAudit(ctx, tx, {
        action: 'tenant.created',
        targetId: row.id,
        detail: { code, name },
      });
      // DB の作成は ops が行う。worker が ops の起動を依頼する
      await enqueueControl(ctx, tx, requestProvisioningJob, {});
      return row;
    }),
  );
  // 運用者への通知に使う
  ctx.log.warn('system_tenant_created', { targetTenantId: created.id });
  return toOutput(created);
}

const transitions = {
  suspend: {
    from: 'active',
    to: 'suspended',
    action: 'tenant.suspended',
    event: 'system_tenant_suspended',
  },
  resume: {
    from: 'suspended',
    to: 'active',
    action: 'tenant.resumed',
    event: 'system_tenant_resumed',
  },
} as const;

export async function changeTenantStatus(
  ctx: SystemContext,
  operation: keyof typeof transitions,
  tenantId: string,
  version: number,
): Promise<TenantOutput> {
  const { from, to, action, event } = transitions[operation];
  const changed = await ctx.control.transaction(async (tx) => {
    const [row] = await tx
      .update(tenants)
      .set({ status: to, updatedAt: ctx.now, version: sql`${tenants.version} + 1` })
      .where(and(eq(tenants.id, tenantId), eq(tenants.version, version), eq(tenants.status, from)))
      .returning(columns);
    if (!row) {
      const [current] = await tx
        .select({ version: tenants.version })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      if (!current) throw new AppError('not_found');
      throw new AppError(current.version === version ? 'invalid_state' : 'version_conflict');
    }
    await recordControlAudit(ctx, tx, { action, targetId: row.id });
    return row;
  });
  ctx.log.warn(event, { targetTenantId: changed.id });
  return toOutput(changed);
}
