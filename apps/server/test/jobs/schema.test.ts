// pg-boss の schema と、アプリ用の user の権限
import { readFileSync, rmSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMigrations } from '../../src/platform/db/internal.ts';
import { withBoss } from '../../src/platform/jobs/boss.ts';
import {
  defineControlJob,
  defineJob,
  jobField,
  redriveDeadJobs,
  syncJobs,
} from '../../src/platform/jobs/index.ts';
import { setUpTenantDatabase } from '../../src/platform/ops/databases.ts';
import { inspect } from '../../src/platform/ops/inspect.ts';
import { sqlOf } from '../../src/platform/ops/jobs.ts';
import { applyPgbossGrants } from '../../src/platform/ops/pgboss-grants.ts';
import { tenantPasswordName } from '../../src/platform/secrets/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { codeOf } from '../support/errors.ts';
import { copyMigrations } from '../support/migrations.ts';

let cluster: TestCluster;
let tenant: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1);
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
});

afterAll(() => cluster.close());

/** pg-boss の package が想定する schema の版 */
const packageVersion = (
  JSON.parse(readFileSync(new URL('../package.json', import.meta.resolve('pg-boss')), 'utf8')) as {
    pgboss: { schema: number };
  }
).pgboss.schema;

describe('pg-boss の schema', () => {
  it('migration の結果が、package の version と定義に一致する', async () => {
    const control = await cluster.ops(cluster.env.names.controlDatabase);
    for (const client of [tenant.ops, control]) {
      const [drift, version] = await withBoss(sqlOf(client), async (boss) => [
        await boss.detectSchemaDrift(),
        await boss.schemaVersion(),
      ]);
      // pg-boss を上げたら、migration を足す
      expect(version).toBe(packageVersion);
      expect(drift).toMatchObject({ ok: true });
    }
  });

  it('アプリ用の user は、pgboss に table を作れず、使わない table を読めない', async () => {
    const password = (await cluster.env.secrets.get(tenantPasswordName(tenant.id))) ?? '';
    const app = await cluster.connect({
      user: tenant.appUser,
      password,
      database: tenant.database,
    });

    for (const statement of [
      'CREATE TABLE pgboss.extra (n int)',
      'SELECT * FROM pgboss.warning',
      'DELETE FROM pgboss.queue',
      // 定義と設定の列は変えられない
      `UPDATE pgboss.queue SET table_name = 'job_common'`,
      'UPDATE pgboss.queue SET dead_letter = NULL',
      'UPDATE pgboss.queue SET retry_limit = 0',
      `SELECT pgboss.delete_queue('dead_letter')`,
      'TRUNCATE pgboss.job_common',
    ]) {
      expect([statement, await codeOf(app.query(statement))]).toEqual([statement, '42501']);
    }
  });

  it('検査が、余分な権限と足りない権限を見つける', async () => {
    const users = { appUser: tenant.appUser, opsUser: cluster.env.names.opsUser };
    const check = async (change: string, undo: string) => {
      await tenant.ops.query(change);
      const violations = await inspect(tenant.ops, users);
      await tenant.ops.query(undo);
      return violations.join(' / ');
    };
    const app = `"${tenant.appUser}"`;
    expect(await inspect(tenant.ops, users)).toEqual([]);

    expect(
      await check(
        `GRANT DELETE ON pgboss.queue TO ${app}`,
        `REVOKE DELETE ON pgboss.queue FROM ${app}`,
      ),
    ).toContain('余分な権限がある: queue DELETE -> app');
    expect(
      await check(
        'GRANT SELECT ON pgboss.job TO PUBLIC',
        'REVOKE SELECT ON pgboss.job FROM PUBLIC',
      ),
    ).toContain('job SELECT -> PUBLIC');
    expect(
      await check(
        `GRANT CREATE ON SCHEMA pgboss TO ${app}`,
        `REVOKE CREATE ON SCHEMA pgboss FROM ${app}`,
      ),
    ).toContain('アプリ用の user が schema を使える: pgboss');
    expect(
      await check(
        'CREATE FUNCTION pgboss.extra() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$',
        'DROP FUNCTION pgboss.extra()',
      ),
    ).toContain('extra() EXECUTE -> PUBLIC');
    expect(
      await check(
        `REVOKE UPDATE (cron_on) ON pgboss.version FROM ${app}`,
        `GRANT UPDATE (cron_on) ON pgboss.version TO ${app}`,
      ),
    ).toContain('権限が足りない: version.cron_on UPDATE -> app');
    expect(
      await check(
        `GRANT UPDATE (retry_limit) ON pgboss.queue TO ${app}`,
        `REVOKE UPDATE (retry_limit) ON pgboss.queue FROM ${app}`,
      ),
    ).toContain('余分な権限がある: queue.retry_limit UPDATE -> app');
  });

  it('権限の付け直しで、余分な列の権限も残らない', async () => {
    const users = { appUser: tenant.appUser, opsUser: cluster.env.names.opsUser };
    await tenant.ops.query(`GRANT UPDATE (name) ON pgboss.queue TO "${tenant.appUser}"`);
    await applyPgbossGrants(tenant.ops, tenant.appUser);
    expect(await inspect(tenant.ops, users)).toEqual([]);
  });
});

describe('queue の定義', () => {
  const plain = defineJob({ name: 'sample.plain', data: { id: jobField.id() } });
  const reset = defineControlJob({ name: 'sample.reset', data: { id: jobField.loginId() } });

  it('ログイン ID を持つ job は、完了した後の保存が 1 日', async () => {
    await syncJobs(sqlOf(tenant.ops), [plain, reset]);
    const { rows } = await tenant.ops.query(
      `SELECT name, deletion_seconds, retry_limit FROM pgboss.queue
       WHERE name = ANY($1) ORDER BY name`,
      [[plain.name, reset.name]],
    );
    expect(rows).toEqual([
      { name: plain.name, deletion_seconds: 7 * 86400, retry_limit: 8 },
      { name: reset.name, deletion_seconds: 86400, retry_limit: 8 },
    ]);
  });

  it.each([
    ['table_name', 'other', false],
    ['partition', 'job_common', true],
  ])('%s が正しくない行があると、ops の処理を中止する', async (_column, table, partition) => {
    await tenant.ops.query(
      `INSERT INTO pgboss.queue (name, policy, retry_limit, retry_delay, retry_backoff,
         expire_seconds, retention_seconds, deletion_seconds, partition, table_name)
       VALUES ('sample.broken', 'standard', 0, 0, false, 60, 60, 60, $2, $1)`,
      [table, partition],
    );
    try {
      const executeSql = sqlOf(tenant.ops);
      const message = 'queue の定義が正しくありません';
      await expect(syncJobs(executeSql, [plain])).rejects.toThrow(message);
      await expect(redriveDeadJobs(executeSql)).rejects.toThrow(message);

      // 適用していない migration があっても、適用せずに中止する
      const base = cluster.env.migrations.tenant;
      const directory = copyMigrations(base.directory, [
        {
          tag: '99_extra',
          when: base.latest + 1,
          sql: 'CREATE TABLE "extra_table" ("n" integer);',
        },
      ]);
      const env = {
        ...cluster.env,
        migrations: { ...cluster.env.migrations, tenant: loadMigrations(directory) },
      };
      const history = async () => {
        const result = await tenant.ops.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations',
        );
        return result.rows[0]?.count;
      };
      const before = await history();
      try {
        await expect(setUpTenantDatabase(env, tenant.id)).rejects.toThrow(message);
        expect(await history()).toBe(before);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    } finally {
      await tenant.ops.query(`DELETE FROM pgboss.queue WHERE name = 'sample.broken'`);
    }
  });
});
