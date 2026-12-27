import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantAppUser, tenantDatabaseName } from '../../src/platform/db/internal.ts';
import {
  bootstrap,
  migrateAll,
  provisionPendingTenants,
  provisionTenant,
  registerTenant,
} from '../../src/platform/ops/index.ts';
import { ensureDatabase } from '../../src/platform/ops/roles.ts';
import { opsPasswordName, tenantPasswordName } from '../../src/platform/secrets/index.ts';
import { createTestCluster, type TestCluster } from '../support/cluster.ts';
import { messageOf, unavailableReason } from '../support/errors.ts';
import { createMemorySecretStore } from '../support/secrets.ts';
import { testContext } from '../support/context.ts';

let cluster: TestCluster;

beforeAll(async () => {
  cluster = await createTestCluster();
});

afterAll(() => cluster.close());

const register = () => {
  const code = `t-${randomBytes(6).toString('hex')}`;
  return registerTenant(cluster.env, { code, name: code });
};
const control = () => cluster.ops(cluster.env.names.controlDatabase);
const status = async (tenantId: string) => {
  const client = await control();
  const result = await client.query<{ status: string }>(
    'SELECT status FROM public.tenants WHERE id = $1',
    [tenantId],
  );
  return result.rows[0]?.status;
};
const provisionAndOpen = async (tenantId: string) => {
  await expect(provisionTenant(cluster.env, tenantId)).resolves.toBe('provisioned');
  expect(await status(tenantId)).toBe('active');
  await expect(cluster.connections.open(tenantId, testContext())).resolves.toBeDefined();
};

describe('provision の再実行', () => {
  it('role だけがある状態から完了する', async () => {
    const id = await register();
    const client = await control();
    await client.query(`CREATE ROLE ${tenantAppUser(id)} LOGIN NOINHERIT CONNECTION LIMIT 40`);
    await provisionAndOpen(id);
  });

  it('接続を閉じたままの DB だけがある状態から完了する', async () => {
    const id = await register();
    const client = await control();
    await client.query(
      `CREATE DATABASE ${tenantDatabaseName(id)} TEMPLATE template0 ALLOW_CONNECTIONS false`,
    );
    await provisionAndOpen(id);
  });

  it('利用中にする直前で落ちた状態から完了し、利用中には何もしない', async () => {
    const id = await register();
    await provisionAndOpen(id);
    const client = await control();
    await client.query(`UPDATE public.tenants SET status = 'provisioning' WHERE id = $1`, [id]);
    await provisionAndOpen(id);
    await expect(provisionTenant(cluster.env, id)).resolves.toBe('skipped');
  });

  it('secret の保存に失敗しても、再実行で完了する', async () => {
    const id = await register();
    const secrets = {
      ...cluster.env.secrets,
      create: () => Promise.reject(new Error('保存できません')),
    };
    await expect(provisionTenant({ ...cluster.env, secrets }, id)).rejects.toThrow(
      '保存できません',
    );
    expect(await status(id)).toBe('provisioning');
    expect(await unavailableReason(cluster.connections.open(id, testContext()))).toBe(
      'provisioning',
    );
    await provisionAndOpen(id);
  });

  it('同時に 2 つ実行しても、1 回だけ作る', async () => {
    const id = await register();
    const results = await Promise.all([
      provisionTenant(cluster.env, id),
      provisionTenant(cluster.env, id),
    ]);
    expect(results.sort()).toEqual(['provisioned', 'skipped']);
    await expect(cluster.connections.open(id, testContext())).resolves.toBeDefined();
  });

  it('1 件の失敗があっても、ほかの作成待ちは作る', async () => {
    const [bad, good] = [await register(), await register()];
    // ops が作っていない role は、ops が変更できない
    const master = await cluster.connect({ ...cluster.master, database: 'postgres' });
    await master.query(`CREATE ROLE ${tenantAppUser(bad)}`);
    try {
      const result = await provisionPendingTenants(cluster.env);
      expect(result.provisioned).toEqual([good]);
      expect(result.failed.map((failure) => failure.tenantId)).toEqual([bad]);
      expect(await status(bad)).toBe('provisioning');
    } finally {
      await master.query(`DROP ROLE ${tenantAppUser(bad)}`);
      const client = await control();
      await client.query('DELETE FROM public.tenants WHERE id = $1', [bad]);
    }
  });

  it('所有者が ops でない DB は使わない', async () => {
    const id = await register();
    await provisionAndOpen(id);
    const work = ensureDatabase(
      await control(),
      tenantDatabaseName(id),
      `${cluster.env.names.opsUser}_other`,
      tenantAppUser(id),
    );
    expect(await messageOf(work)).toContain('所有者');
  });
});

describe('bootstrap の再実行', () => {
  it('何度実行しても同じ結果になり、password は変わらない', async () => {
    const before = await cluster.env.secrets.get(opsPasswordName);
    await bootstrap(cluster.env, cluster.master);
    await bootstrap(cluster.env, cluster.master);
    expect(await cluster.env.secrets.get(opsPasswordName)).toBe(before);
    const id = await register();
    await provisionAndOpen(id);
    expect(await cluster.env.secrets.get(tenantPasswordName(id))).toMatch(/^[\w-]{43}$/);
  });

  it('既にいる ops 用の user にも、接続の数の上限を付ける', async () => {
    const { opsUser } = cluster.env.names;
    const master = await cluster.connect({ ...cluster.master, database: 'postgres' });
    const limit = async () => {
      const result = await master.query<{ limit: number }>(
        'SELECT rolconnlimit AS limit FROM pg_roles WHERE rolname = $1',
        [opsUser],
      );
      return result.rows[0]?.limit;
    };
    await master.query(`ALTER ROLE ${opsUser} CONNECTION LIMIT -1`);

    await bootstrap(cluster.env, cluster.master);

    expect(await limit()).toBe(20);
  });

  it('ops 用の user と、接続を閉じたままの共通 DB だけがある状態から完了する', async () => {
    const name = `${cluster.env.names.opsUser.replace(/_ops$/, '')}x`;
    const names = {
      opsUser: `${name}_ops`,
      controlDatabase: `${name}_control`,
      controlAppUser: `${name}_control_app`,
    };
    const master = await cluster.connect({ ...cluster.master, database: 'postgres' });
    await master.query(`CREATE ROLE ${names.opsUser} LOGIN CREATEDB CREATEROLE`);
    const env = { ...cluster.env, names, secrets: createMemorySecretStore() };
    await bootstrap(env, cluster.master);
    await bootstrap(env, cluster.master);
  });
});

describe('アプリ用の user が自分を変えた後', () => {
  it('migrate で password と設定が戻り、元どおり使える', async () => {
    const id = await register();
    await provisionAndOpen(id);
    const appUser = tenantAppUser(id);
    const database = tenantDatabaseName(id);
    const original = (await cluster.env.secrets.get(tenantPasswordName(id))) ?? '';
    const app = await cluster.connect({ user: appUser, password: original, database });
    await app.query(`ALTER ROLE CURRENT_USER SET search_path = 'nowhere'`);
    await app.query(`ALTER ROLE CURRENT_USER IN DATABASE ${database} SET statement_timeout = 1`);
    await app.query(`ALTER ROLE CURRENT_USER PASSWORD '${randomBytes(16).toString('hex')}'`);

    const connections = () => cluster.createConnections().open(id, testContext());
    expect(await unavailableReason(connections())).toBe('connection_failed');

    expect((await migrateAll(cluster.env)).failed).toBeUndefined();
    const ctx = await connections();
    const result = await ctx.db.execute(
      sql`SELECT current_setting('search_path') AS path, tenant_id FROM tenant_info`,
    );
    expect(result.rows).toEqual([{ path: '"$user", public', tenant_id: id }]);
    const client = await control();
    const settings = await client.query(
      'SELECT FROM pg_db_role_setting WHERE setrole = $1::regrole',
      [appUser],
    );
    expect(settings.rows).toEqual([]);
  });
});
