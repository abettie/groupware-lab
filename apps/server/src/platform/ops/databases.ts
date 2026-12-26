import { tenantAppUser, tenantDatabaseName } from '../db/internal.ts';
import type pg from 'pg';
import { assertQueueDefinitions, syncJobs } from '../jobs/index.ts';
import { controlPasswordName, tenantPasswordName } from '../secrets/index.ts';
import { withOps } from './connect.ts';
import type { OpsEnvironment } from './environment.ts';
import { sqlOf } from './jobs.ts';
import { migrateDatabase } from './migrate.ts';
import { ensureAppRole, ensureDatabase } from './roles.ts';
import { secureDatabase } from './secure.ts';

/** 版を上げる migration が queue の値を SQL に使うので、適用の前にも検査する */
async function assertExistingQueues(client: pg.Client): Promise<void> {
  // 最初の作成では、まだ table がない
  const { rows } = await client.query<{ exists: boolean }>(
    `SELECT to_regclass('pgboss.queue') IS NOT NULL AS "exists"`,
  );
  if (rows[0]?.exists) await assertQueueDefinitions(sqlOf(client));
}

/** 共通 DB の migration、権限、検査 */
export async function setUpControlDatabase(env: OpsEnvironment): Promise<void> {
  const { names } = env;
  await withOps(env, names.controlDatabase, async (client) => {
    await ensureAppRole(client, env.secrets, names.controlAppUser, controlPasswordName);
    await assertExistingQueues(client);
    await migrateDatabase(client, env.migrations.control);
    await syncJobs(sqlOf(client), env.jobs.control);
    await secureDatabase(client, {
      appUser: names.controlAppUser,
      opsUser: names.opsUser,
      tables: env.tables.control,
    });
  });
}

/** テナント DB の migration、照合用の行、権限、検査。検査に通ったときだけ利用できる版にする */
export async function setUpTenantDatabase(env: OpsEnvironment, tenantId: string): Promise<void> {
  await withOps(env, tenantDatabaseName(tenantId), async (client) => {
    const appUser = tenantAppUser(tenantId);
    await ensureAppRole(client, env.secrets, appUser, tenantPasswordName(tenantId));
    await assertExistingQueues(client);
    await migrateDatabase(client, env.migrations.tenant);
    await client.query(
      `INSERT INTO public.tenant_info (tenant_id)
       SELECT $1::uuid WHERE NOT EXISTS (SELECT FROM public.tenant_info)`,
      [tenantId],
    );
    const info = await client.query<{ tenant_id: string }>(
      'SELECT tenant_id FROM public.tenant_info',
    );
    // 違っていても上書きしない。復元先の誤りなどは人が調べる
    if (info.rows.length !== 1 || info.rows[0]?.tenant_id !== tenantId) {
      throw new Error('tenant_info がテナントと一致しません');
    }
    // schema_version の更新より前に、queue をそろえる
    await syncJobs(sqlOf(client), env.jobs.tenant);
    try {
      await secureDatabase(client, {
        appUser,
        opsUser: env.names.opsUser,
        tables: env.tables.tenant,
        onPassed: () =>
          client.query('UPDATE public.tenant_info SET schema_version = $1', [
            env.migrations.tenant.latest,
          ]),
      });
    } catch (error) {
      await client.query('UPDATE public.tenant_info SET schema_version = NULL');
      throw error;
    }
  });
}

/** テナントの user と DB を作り、使える状態にする */
export async function createTenantDatabase(env: OpsEnvironment, tenantId: string): Promise<void> {
  const appUser = tenantAppUser(tenantId);
  await withOps(env, env.names.controlDatabase, async (client) => {
    await ensureAppRole(client, env.secrets, appUser, tenantPasswordName(tenantId));
    await ensureDatabase(client, tenantDatabaseName(tenantId), env.names.opsUser, appUser);
  });
  await setUpTenantDatabase(env, tenantId);
}
