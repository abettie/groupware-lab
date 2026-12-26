import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { inspect } from '../../src/platform/ops/inspect.ts';
import { controlPasswordName, tenantPasswordName } from '../../src/platform/secrets/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { codeOf } from '../support/errors.ts';

const DENIED = '42501';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
});

afterAll(() => cluster.close());

const secret = async (name: string) => (await cluster.env.secrets.get(name)) ?? '';

async function appLogin(tenant: TestTenant, database = tenant.database) {
  const password = await secret(tenantPasswordName(tenant.id));
  return { user: tenant.appUser, password, database };
}

describe('CONNECT の権限', () => {
  it('テナントの user は、固定の DB にも、ほかのテナントと共通の DB にも接続できない', async () => {
    // 並行する別の実行の DB は、途中で消えるので対象にしない
    const others = await a.ops.query<{ name: string }>(
      `SELECT datname AS name FROM pg_database
       WHERE datallowconn AND datname <> $1
         AND (datname IN ('postgres', 'template1') OR pg_get_userbyid(datdba) = $2)`,
      [a.database, cluster.env.names.opsUser],
    );
    const names = others.rows.map((row) => row.name);
    expect(names).toEqual(
      expect.arrayContaining([
        b.database,
        cluster.env.names.controlDatabase,
        'postgres',
        'template1',
      ]),
    );
    for (const name of names) {
      expect([name, await codeOf(cluster.connect(await appLogin(a, name)))]).toEqual([
        name,
        DENIED,
      ]);
    }
  });

  it('共通 DB の user は、テナントの DB に接続できない', async () => {
    const login = {
      user: cluster.env.names.controlAppUser,
      password: await secret(controlPasswordName),
      database: a.database,
    };
    expect(await codeOf(cluster.connect(login))).toBe(DENIED);
  });
});

describe('テナントの user にできないこと', () => {
  it.each([
    'CREATE TABLE public.x (id int)',
    'CREATE TEMP TABLE x (id int)',
    'CREATE SCHEMA x',
    'CREATE ROLE x',
    'CREATE DATABASE x',
    'GRANT pg_read_all_data TO CURRENT_USER',
    'ALTER ROLE CURRENT_USER SUPERUSER',
    'ALTER ROLE CURRENT_USER CREATEDB',
    "COPY (SELECT 1) TO PROGRAM 'true'",
    "SELECT pg_read_file('postgresql.conf')",
    'CREATE EXTENSION dblink',
    'CREATE EXTENSION postgres_fdw',
    'UPDATE public.tenant_info SET schema_version = 1',
    'DELETE FROM public.tenant_info',
    'ALTER TABLE public.tenant_info ADD COLUMN x int',
    'SELECT FROM drizzle.__drizzle_migrations',
  ])('%s', async (statement) => {
    const app = await cluster.connect(await appLogin(a));
    expect(await codeOf(app.query(statement))).toBe(DENIED);
  });

  it('ほかの role になれず、password も変えられない', async () => {
    const app = await cluster.connect(await appLogin(a));
    const { opsUser } = cluster.env.names;
    for (const statement of [
      `SET ROLE ${opsUser}`,
      `SET SESSION AUTHORIZATION ${opsUser}`,
      `SET ROLE ${b.appUser}`,
      `ALTER ROLE ${b.appUser} PASSWORD 'x'`,
      `GRANT ${b.appUser} TO CURRENT_USER`,
    ]) {
      expect([statement, await codeOf(app.query(statement))]).toEqual([statement, DENIED]);
    }
  });

  it('table の権限を、ほかに与えられない', async () => {
    const app = await cluster.connect(await appLogin(a));
    // 権限を与える権限がない GRANT は、error ではなく何もしない
    await app.query('GRANT SELECT ON public.tenant_info TO PUBLIC');
    const violations = await inspect(a.ops, {
      appUser: a.appUser,
      opsUser: cluster.env.names.opsUser,
    });
    expect(violations).toEqual([]);
  });
});

describe('catalog から分かること', () => {
  it('テナントのコードと名前、ほかのテナントの query は見えない', async () => {
    const [app, other] = await Promise.all([
      cluster.connect(await appLogin(a)),
      cluster.connect(await appLogin(b)),
    ]);
    const marker = 'secret-marker-of-b';
    const running = other.query(`SELECT pg_sleep(1) /* ${marker} */`);
    const seen: unknown[] = [];
    for (const statement of [
      'SELECT * FROM pg_database',
      'SELECT * FROM pg_roles',
      'SELECT * FROM pg_shdescription',
      'SELECT datname, usename, application_name, query FROM pg_stat_activity',
      `SELECT shobj_description(oid, 'pg_database') FROM pg_database`,
    ]) {
      seen.push((await app.query(statement)).rows);
    }
    const activity = await app.query(
      'SELECT query FROM pg_stat_activity WHERE usename = $1 AND datname = $2',
      [b.appUser, b.database],
    );
    await running;

    const text = JSON.stringify(seen);
    for (const tenant of [a, b]) {
      expect(text).not.toContain(tenant.code);
      expect(text).not.toContain(`Test ${tenant.code}`);
    }
    expect(text).not.toContain(marker);
    // 接続があることは分かるが、内容は伏せられる
    expect(activity.rows).toContainEqual({ query: '<insufficient privilege>' });
  });
});
