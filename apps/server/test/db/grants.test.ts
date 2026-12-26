import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/platform/clock/index.ts';
import { setUpTenantDatabase } from '../../src/platform/ops/databases.ts';
import { migrateAll } from '../../src/platform/ops/index.ts';
import { inspect } from '../../src/platform/ops/inspect.ts';
import { secureDatabase } from '../../src/platform/ops/secure.ts';
import type { TableClasses } from '../../src/platform/ops/tables.ts';
import { tenantPasswordName } from '../../src/platform/secrets/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { codeOf, messageOf, unavailableReason } from '../support/errors.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
});

afterAll(() => cluster.close());

const schemaVersion = async (tenant: TestTenant) => {
  const result = await tenant.ops.query<{ version: string | null }>(
    'SELECT schema_version AS version FROM public.tenant_info',
  );
  return result.rows[0]?.version;
};
const latest = () => String(cluster.env.migrations.tenant.latest);
const setUp = (tenant: TestTenant) => setUpTenantDatabase(cluster.env, tenant.id);

describe('区分ごとの権限', () => {
  const statements = {
    SELECT: (table: string) => `SELECT * FROM ${table}`,
    INSERT: (table: string) => `INSERT INTO ${table} (n) VALUES (1)`,
    UPDATE: (table: string) => `UPDATE ${table} SET n = 2`,
    DELETE: (table: string) => `DELETE FROM ${table}`,
    TRUNCATE: (table: string) => `TRUNCATE ${table}`,
  };
  const allowed = {
    entity: ['SELECT', 'INSERT', 'UPDATE'],
    relation: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    ephemeral: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
    appendOnly: ['SELECT', 'INSERT'],
    readOnly: ['SELECT'],
  } as const;

  it('区分のとおりの操作だけができる', async () => {
    const tables = new Map(cluster.env.tables.tenant);
    for (const tableClass of Object.keys(allowed) as (keyof typeof allowed)[]) {
      const table = `sample_${tableClass.toLowerCase()}`;
      await a.ops.query(`CREATE TABLE public.${table} (n int)`);
      // 付け直しの前の権限は残らない
      await a.ops.query(`GRANT ALL ON public.${table} TO ${a.appUser}, PUBLIC`);
      tables.set(table, tableClass);
    }
    await secureDatabase(a.ops, {
      appUser: a.appUser,
      opsUser: cluster.env.names.opsUser,
      tables,
    });

    const password = (await cluster.env.secrets.get(tenantPasswordName(a.id))) ?? '';
    const app = await cluster.connect({ user: a.appUser, password, database: a.database });
    for (const [tableClass, operations] of Object.entries(allowed)) {
      for (const [operation, statement] of Object.entries(statements)) {
        const work = app.query(statement(`public.sample_${tableClass.toLowerCase()}`));
        const can = (operations as readonly string[]).includes(operation);
        const actual = can ? await work.then(() => 'ok') : await codeOf(work);
        expect([tableClass, operation, actual]).toEqual([
          tableClass,
          operation,
          can ? 'ok' : '42501',
        ]);
      }
    }
    for (const tableClass of Object.keys(allowed)) {
      await a.ops.query(`DROP TABLE public.sample_${tableClass.toLowerCase()}`);
    }
  });

  it.each([
    ['区分のない table', 'CREATE TABLE public.stray (n int)', 'DROP TABLE public.stray'],
    ['view', 'CREATE VIEW public.stray AS SELECT 1 AS n', 'DROP VIEW public.stray'],
  ])('%s があると失敗し、利用できる版にならない', async (_, create, drop) => {
    await a.ops.query(create);
    try {
      expect(await messageOf(setUp(a))).toContain('区分のない table か view があります: stray');
      expect(await schemaVersion(a)).toBeNull();
    } finally {
      await a.ops.query(drop);
    }
    await setUp(a);
    expect(await schemaVersion(a)).toBe(latest());
  });

  it('code にある table が DB になければ失敗する', async () => {
    const tables: TableClasses = new Map([...cluster.env.tables.tenant, ['absent', 'entity']]);
    const work = secureDatabase(a.ops, {
      appUser: a.appUser,
      opsUser: cluster.env.names.opsUser,
      tables,
    });
    expect(await messageOf(work)).toContain('DB にありません: absent');
  });
});

describe('分離の検査', () => {
  const role = () => `${cluster.env.names.opsUser}_extra`;

  beforeAll(async () => {
    await a.ops.query(`CREATE ROLE ${role()} LOGIN`);
  });

  it.each([
    [
      'ほかの user への CONNECT',
      () => `GRANT CONNECT ON DATABASE ${a.database} TO ${role()}`,
      () => `REVOKE CONNECT ON DATABASE ${a.database} FROM ${role()}`,
      'ほかの user がこの DB に接続できる',
    ],
    [
      'アプリ用の user の、role への所属',
      () => `GRANT ${role()} TO ${a.appUser}`,
      () => `REVOKE ${role()} FROM ${a.appUser}`,
      'ほかの role に所属している',
    ],
    [
      '列の GRANT',
      () => `GRANT SELECT (tenant_id) ON public.tenant_info TO ${role()}`,
      () => `REVOKE SELECT (tenant_id) ON public.tenant_info FROM ${role()}`,
      'tenant_info.tenant_id',
    ],
    [
      'DB への CREATE',
      () => `GRANT CREATE ON DATABASE ${a.database} TO ${a.appUser}`,
      () => `REVOKE CREATE ON DATABASE ${a.database} FROM ${a.appUser}`,
      'DB に作成できる',
    ],
  ])('%s を検出し、利用を止める', async (_, grant, revoke, violation) => {
    await a.ops.query(grant());
    try {
      expect(await messageOf(setUp(a))).toContain(violation);
      expect(await schemaVersion(a)).toBeNull();
      const connections = cluster.createConnections();
      expect(await unavailableReason(connections.open(a.id, { now: systemClock() }))).toBe(
        'schema_outdated',
      );
      // migrate でも止まり、ほかのテナントは実行しない
      const result = await migrateAll(cluster.env);
      expect(result).toMatchObject({ migrated: [], failed: { tenantId: a.id }, pending: [b.id] });
    } finally {
      await a.ops.query(revoke());
    }
    await setUp(a);
    expect(await schemaVersion(a)).toBe(latest());
  });

  it.each([
    ['public の function', []],
    [
      'extension に属する function',
      ['CREATE EXTENSION btree_gist', 'ALTER EXTENSION btree_gist ADD FUNCTION public.definer()'],
    ],
  ])('SECURITY DEFINER の %s を検出する', async (_, attach) => {
    await a.ops.query(
      `CREATE FUNCTION public.definer() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1'`,
    );
    try {
      for (const statement of attach) await a.ops.query(statement);
      expect(await messageOf(setUp(a))).toContain('SECURITY DEFINER の function がある: definer()');
      expect(await schemaVersion(a)).toBeNull();
    } finally {
      if (attach.length > 0) {
        await a.ops.query('DROP EXTENSION btree_gist CASCADE');
      }
      await a.ops.query('DROP FUNCTION IF EXISTS public.definer()');
    }
    await setUp(a);
    expect(await schemaVersion(a)).toBe(latest());
  });

  it('PUBLIC に CONNECT が戻ると、その DB も、ほかのテナントも検査に通らない', async () => {
    // commit すると並行する別の実行の検査にも影響するので、transaction の中で調べて戻す
    const violations = async (tenant: TestTenant) => {
      await tenant.ops.query('BEGIN');
      try {
        await tenant.ops.query(`GRANT CONNECT ON DATABASE ${a.database} TO PUBLIC`);
        const users = { appUser: tenant.appUser, opsUser: cluster.env.names.opsUser };
        return (await inspect(tenant.ops, users)).join(' / ');
      } finally {
        await tenant.ops.query('ROLLBACK');
      }
    };
    expect(await violations(a)).toContain('ほかの user がこの DB に接続できる');
    expect(await violations(b)).toContain(
      `アプリ用の user がほかの DB に接続できる: ${a.database}`,
    );
    await setUp(a);
    await setUp(b);
  });

  it.each([
    [
      '既定の権限',
      () => `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO ${role()}`,
      () => `ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE SELECT ON TABLES FROM ${role()}`,
      'ALTER DEFAULT PRIVILEGES',
    ],
    ['large object', () => 'SELECT lo_create(424242)', () => 'SELECT lo_unlink(424242)', '424242'],
  ])('%s を検出する', async (_, create, drop, violation) => {
    await a.ops.query(create());
    try {
      expect(await messageOf(setUp(a))).toContain(violation);
      expect(await schemaVersion(a)).toBeNull();
    } finally {
      await a.ops.query(drop());
    }
    await setUp(a);
    expect(await schemaVersion(a)).toBe(latest());
  });

  it('共通 DB の違反は migrate を失敗させる', async () => {
    const control = await cluster.ops(cluster.env.names.controlDatabase);
    const database = cluster.env.names.controlDatabase;
    await control.query(`GRANT CONNECT ON DATABASE ${database} TO ${role()}`);
    try {
      expect(await messageOf(migrateAll(cluster.env))).toContain('ほかの user がこの DB');
    } finally {
      await control.query(`REVOKE CONNECT ON DATABASE ${database} FROM ${role()}`);
    }
  });
});
