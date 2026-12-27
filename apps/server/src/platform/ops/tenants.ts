import type pg from 'pg';
import { recordControlAudit } from '../audit/index.ts';
import { systemClock } from '../clock/index.ts';
import { withLock, withOps } from './connect.ts';
import { withOpsControl } from './context.ts';
import { createTenantDatabase, setUpControlDatabase, setUpTenantDatabase } from './databases.ts';
import type { OpsEnvironment } from './environment.ts';

/** 共通 DB に接続し、ほかの ops を待ってから実行する */
function withControlLock<T>(env: OpsEnvironment, run: (client: pg.Client) => Promise<T>) {
  return withOps(env, env.names.controlDatabase, (client) => withLock(client, () => run(client)));
}

export interface Failure {
  tenantId: string;
  error: unknown;
}

/** テナントを作成待ちで登録し、ID を返す。同じコードがあれば、その ID を返す */
export async function registerTenant(
  env: OpsEnvironment,
  tenant: { code: string; name: string },
): Promise<string> {
  return withOps(env, env.names.controlDatabase, async (client) => {
    await client.query(
      'INSERT INTO public.tenants (code, name) VALUES ($1, $2) ON CONFLICT (code) DO NOTHING',
      [tenant.code, tenant.name],
    );
    const result = await client.query<{ id: string }>(
      'SELECT id FROM public.tenants WHERE code = $1',
      [tenant.code],
    );
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error('テナントを登録できませんでした');
    return id;
  });
}

/** 作成待ちのテナントの DB と user を作り、利用中にする。作成待ちでなければ何もしない */
export async function provisionTenant(
  env: OpsEnvironment,
  tenantId: string,
): Promise<'provisioned' | 'skipped'> {
  return withControlLock(env, async (client) => {
    const result = await client.query<{ status: string }>(
      'SELECT status FROM public.tenants WHERE id = $1',
      [tenantId],
    );
    const status = result.rows[0]?.status;
    if (status === undefined) throw new Error('テナントがありません');
    if (status !== 'provisioning') return 'skipped';

    await createTenantDatabase(env, tenantId);
    await client.query(
      `UPDATE public.tenants SET status = 'active', updated_at = $2, version = version + 1
       WHERE id = $1 AND status = 'provisioning'`,
      [tenantId, systemClock()],
    );
    return 'provisioned';
  });
}

/** 作成待ちのすべてのテナントを作る。失敗しても、ほかのテナントは続ける */
export async function provisionPendingTenants(
  env: OpsEnvironment,
): Promise<{ provisioned: string[]; failed: Failure[] }> {
  const pending = await withOps(env, env.names.controlDatabase, (client) =>
    client.query<{ id: string }>(
      `SELECT id FROM public.tenants WHERE status = 'provisioning' ORDER BY created_at, id`,
    ),
  );
  const provisioned: string[] = [];
  const failed: Failure[] = [];
  for (const { id } of pending.rows) {
    try {
      if ((await provisionTenant(env, id)) === 'provisioned') provisioned.push(id);
    } catch (error) {
      failed.push({ tenantId: id, error });
    }
  }
  return { provisioned, failed };
}

/**
 * 共通 DB、続けてテナント DB を 1 つずつ migration する(停止中も含む)。
 * テナントで失敗したら止める。再実行すると続きから進む
 */
export async function migrateAll(env: OpsEnvironment): Promise<Migrated> {
  const result = await migrateDatabases(env);
  await withOpsControl(env, (ctx) =>
    ctx.control.transaction((tx) =>
      recordControlAudit(ctx, tx, {
        action: 'ops.migrated',
        detail: {
          migrated: result.migrated.length,
          pending: result.pending.length,
          failed: result.failed !== undefined,
        },
        actor: 'ops',
      }),
    ),
  );
  return result;
}

interface Migrated {
  migrated: string[];
  failed?: Failure;
  pending: string[];
}

async function migrateDatabases(env: OpsEnvironment): Promise<Migrated> {
  return withControlLock(env, async (client) => {
    await setUpControlDatabase(env);
    const result = await client.query<{ id: string }>(
      `SELECT id FROM public.tenants WHERE status IN ('active', 'suspended')
       ORDER BY created_at, id`,
    );
    const ids = result.rows.map((row) => row.id);
    const migrated: string[] = [];
    for (const [i, tenantId] of ids.entries()) {
      try {
        await setUpTenantDatabase(env, tenantId);
      } catch (error) {
        return { migrated, failed: { tenantId, error }, pending: ids.slice(i + 1) };
      }
      migrated.push(tenantId);
    }
    return { migrated, pending: [] };
  });
}
