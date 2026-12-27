// アプリと同じ context。監査ログの記録と job の登録に使う
import type { controlAuditActions } from '@groupware-lab/contract/audit';
import type { AuditEntry } from '@groupware-lab/contract/common/audit';
import { recordControlAudit } from '../audit/index.ts';
import { systemClock } from '../clock/index.ts';
import {
  createAppPool,
  createControlDb,
  createTenantDb,
  tenantDatabaseName,
} from '../db/internal.ts';
import {
  buildTenantContext,
  createPublicContext,
  verifyTenantDatabase,
  type ControlContext,
  type TenantContext,
} from '../tenant/index.ts';
import { opsPassword } from './connect.ts';
import type { OpsEnvironment } from './environment.ts';

/** ops 用の user の接続で実行する。1 回の実行の request ID は 1 つ */
export async function withOpsControl<T>(
  env: OpsEnvironment,
  run: (ctx: ControlContext) => Promise<T>,
): Promise<T> {
  const password = await opsPassword(env);
  const pool = createAppPool({
    server: env.server,
    user: env.names.opsUser,
    database: env.names.controlDatabase,
    password: () => Promise.resolve(password),
    max: 1,
  });
  try {
    const base = createPublicContext({ now: systemClock(), log: env.log });
    return await run(Object.freeze({ ...base, control: createControlDb(pool) }));
  } finally {
    await pool.end();
  }
}

/** ops 用の user の接続で、1 つのテナントの処理を実行する。ファイルは使えない */
export async function withOpsTenant<T>(
  env: OpsEnvironment,
  tenant: { id: string; code: string; name: string },
  run: (ctx: TenantContext) => Promise<T>,
): Promise<T> {
  const password = await opsPassword(env);
  const user = env.names.opsUser;
  const pool = createAppPool({
    server: env.server,
    user,
    database: tenantDatabaseName(tenant.id),
    password: () => Promise.resolve(password),
    max: 1,
    verify: (client) =>
      verifyTenantDatabase(client, {
        tenantId: tenant.id,
        user,
        requiredSchemaVersion: env.migrations.tenant.latest,
      }),
  });
  try {
    const base = createPublicContext({ now: systemClock(), log: env.log });
    return await run(buildTenantContext(base, tenant, createTenantDb(pool, tenant.id)));
  } finally {
    await pool.end();
  }
}

/** 処理の後の記録に失敗した場合に true。呼び出し元は、結果を出した上で失敗にする */
export interface Recorded {
  unrecorded?: true;
}

/** 終わった処理を記録する。失敗しても呼び出し元の結果を失わないように、throw しない */
export async function recordFinished(
  env: OpsEnvironment,
  entry: AuditEntry<typeof controlAuditActions>,
): Promise<Recorded> {
  try {
    await withOpsControl(env, (ctx) =>
      ctx.control.transaction((tx) => recordControlAudit(ctx, tx, { ...entry, actor: 'ops' })),
    );
    return {};
  } catch (error) {
    env.log.error('ops_audit_failed', error, { action: entry.action });
    return { unrecorded: true };
  }
}
