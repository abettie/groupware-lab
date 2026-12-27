import { LoginId, TenantCode } from '@groupware-lab/contract/auth';
import { Email } from '@groupware-lab/contract/common/email';
import { InitialAdmin } from '@groupware-lab/contract/tenant';
import { and, eq, sql } from 'drizzle-orm';
import type pg from 'pg';
import { recordControlAudit } from '../audit/index.ts';
import { registerTenantAdmin, requestTenantAdminLink } from '../auth/ops.ts';
import { tenants } from '../tenant/control-schema.ts';
import { tryWithProvisionLock, withLock, withOps } from './connect.ts';
import { recordFinished, withOpsControl, withOpsTenant, type Recorded } from './context.ts';
import { createTenantDatabase, setUpControlDatabase, setUpTenantDatabase } from './databases.ts';
import { describeOpsError } from './describe-error.ts';
import type { OpsEnvironment } from './environment.ts';
import { parse } from './parse.ts';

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

interface TenantRow {
  id: string;
  code: string;
  name: string;
  status: string;
  initial_admin: unknown;
}

/** 最初の管理者の登録。前の回で済んでいれば、何もしない */
async function registerInitialAdmin(env: OpsEnvironment, tenant: TenantRow, admin: InitialAdmin) {
  await withOpsTenant(env, tenant, (ctx) =>
    ctx.db.transaction((tx) => registerTenantAdmin(ctx, tx, admin)),
  );
}

/** 利用中にして、共通 DB に残した個人情報を消す */
async function activate(env: OpsEnvironment, tenantId: string): Promise<void> {
  await withOpsControl(env, (ctx) =>
    ctx.control.transaction(async (tx) => {
      const [updated] = await tx
        .update(tenants)
        .set({
          status: 'active',
          initialAdmin: null,
          updatedAt: ctx.now,
          version: sql`${tenants.version} + 1`,
        })
        .where(and(eq(tenants.id, tenantId), eq(tenants.status, 'provisioning')))
        .returning({ id: tenants.id });
      if (!updated) throw new Error('テナントが作成待ちではありません');
      await recordControlAudit(ctx, tx, {
        action: 'tenant.provisioned',
        targetId: tenantId,
        actor: 'ops',
      });
    }),
  );
}

/**
 * 作成待ちのテナントの DB と user を作り、最初の管理者を登録して利用中にする。
 * 作成待ちでなければ何もしない。途中で失敗しても、再実行で続きから進む
 */
export async function provisionTenant(
  env: OpsEnvironment,
  tenantId: string,
): Promise<'provisioned' | 'skipped'> {
  return withControlLock(env, async (client) => {
    const result = await client.query<TenantRow>(
      'SELECT id, code, name, status, initial_admin FROM public.tenants WHERE id = $1',
      [tenantId],
    );
    const tenant = result.rows[0];
    if (!tenant) throw new Error('テナントがありません');
    if (tenant.status !== 'provisioning') return 'skipped';
    // API が書いた値なので、DB を作る前に検証し直す。ops が登録したテナントには、値がない
    const admin =
      tenant.initial_admin === null
        ? null
        : parse(InitialAdmin, tenant.initial_admin, '最初の管理者の情報');

    await createTenantDatabase(env, tenant.id);
    if (admin) await registerInitialAdmin(env, tenant, admin);
    await activate(env, tenant.id);
    return 'provisioned';
  });
}

/**
 * 利用中のテナントの、有効なテナント管理者に、設定用のメールを送り直す。
 * email を渡すと、だれもパスワードを設定していないテナントに限って、宛先を直す。
 * 停止が同時に行われた場合、登録した job は再開するまで実行されない
 */
export async function inviteTenantAdmin(
  env: OpsEnvironment,
  input: { code: string; loginId: string; email?: string | undefined },
): Promise<{ tenantId: string; userId: string }> {
  const code = parse(TenantCode, input.code, 'テナントコード');
  const loginId = parse(LoginId, input.loginId, 'ログイン ID ');
  const newEmail =
    input.email === undefined ? undefined : parse(Email, input.email, 'メールアドレス');
  const result = await withOps(env, env.names.controlDatabase, (client) =>
    client.query<TenantRow>('SELECT id, code, name, status FROM public.tenants WHERE code = $1', [
      code,
    ]),
  );
  const tenant = result.rows[0];
  if (!tenant) throw new Error('テナントがありません');
  if (tenant.status !== 'active') throw new Error('利用中のテナントではありません');

  // テナントの DB より先に記録する。後で失敗した場合は、共通 DB の記録だけが残る
  const record = () =>
    withOpsControl(env, (ctx) =>
      ctx.control.transaction((tx) =>
        recordControlAudit(ctx, tx, {
          action: 'tenant.admin_link_requested',
          targetId: tenant.id,
          actor: 'ops',
        }),
      ),
    );
  const userId = await withOpsTenant(env, tenant, (ctx) =>
    requestTenantAdminLink(ctx, { loginId, newEmail }, record),
  );
  return { tenantId: tenant.id, userId };
}

/**
 * 作成待ちのテナントがなくなるまで作る。失敗しても、ほかのテナントは続ける。
 * ほかの provision が実行中なら、何もせず busy を返す。
 * 時間切れや途中の例外でも結果が残るように、1 件ごとに log を出す
 */
export async function provisionPendingTenants(
  env: OpsEnvironment,
): Promise<{ busy: boolean; provisioned: string[]; failed: Failure[] }> {
  const provisioned: string[] = [];
  const failed: Failure[] = [];
  const locked = await withOps(env, env.names.controlDatabase, (client) =>
    tryWithProvisionLock(client, async () => {
      // 1 つのテナントは 1 回だけ試すので、失敗が続いても終わる
      const attempted: string[] = [];
      // 実行中に登録された分は、ほかの provision が終了するので、読み直して処理する
      for (;;) {
        const pending = await client.query<{ id: string }>(
          `SELECT id FROM public.tenants WHERE status = 'provisioning' AND id <> ALL ($1::uuid[])
           ORDER BY created_at, id`,
          [attempted],
        );
        if (pending.rows.length === 0) return;
        for (const { id } of pending.rows) {
          attempted.push(id);
          const log = env.log.child({ tenantId: id });
          try {
            if ((await provisionTenant(env, id)) === 'provisioned') {
              provisioned.push(id);
              log.info('tenant_provisioned');
            }
          } catch (error) {
            failed.push({ tenantId: id, error });
            log.error('ops_tenant_failed', error, { detail: describeOpsError(error) });
          }
        }
      }
    }),
  );
  return { busy: locked === undefined, provisioned, failed };
}

/**
 * 共通 DB、続けてテナント DB を 1 つずつ migration する(停止中も含む)。
 * テナントで失敗したら止める。再実行すると続きから進む
 */
export async function migrateAll(env: OpsEnvironment): Promise<Migrated> {
  const result = await migrateDatabases(env);
  const recorded = await recordFinished(env, {
    action: 'ops.migrated',
    detail: {
      migrated: result.migrated.length,
      pending: result.pending.length,
      failed: result.failed !== undefined,
    },
  });
  return { ...result, ...recorded };
}

interface Migrated extends Recorded {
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
