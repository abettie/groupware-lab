import { appendFileSync, readdirSync, rmSync } from 'node:fs';
import type pg from 'pg';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadMigrations } from '../../src/platform/db/internal.ts';
import { opsPasswordName } from '../../src/platform/secrets/index.ts';
import { migrateAll, type OpsEnvironment } from '../../src/platform/ops/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { codeOf, unavailableReason } from '../support/errors.ts';
import { copyMigrations, type ExtraMigration } from '../support/migrations.ts';
import { testContext } from '../support/context.ts';
import { waitFor } from '../support/jobs.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
const directories: string[] = [];

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
});

afterAll(async () => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  await cluster.close();
});

const base = () => cluster.env.migrations.tenant;
const added = (name: string, offset: number, sql: string): ExtraMigration => ({
  tag: `${String(offset + 10)}_${name}`,
  when: base().latest + offset,
  sql,
});

/** tenant の migration に file を足した ops の環境 */
function environment(extra: ExtraMigration[], tables: string[]): OpsEnvironment {
  const directory = copyMigrations(base().directory, extra);
  directories.push(directory);
  return {
    ...cluster.env,
    migrations: { ...cluster.env.migrations, tenant: loadMigrations(directory) },
    tables: {
      ...cluster.env.tables,
      tenant: new Map([
        ...cluster.env.tables.tenant,
        ...tables.map((name) => [name, 'entity'] as const),
      ]),
    },
  };
}

const state = async (tenant: TestTenant) => {
  const result = await tenant.ops.query<{ history: number; version: string; tables: string }>(
    `SELECT (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS history,
       (SELECT schema_version FROM public.tenant_info) AS version,
       (SELECT string_agg(tablename, ',' ORDER BY tablename) FROM pg_tables
        WHERE schemaname = 'public') AS tables`,
  );
  return result.rows[0];
};

const usable = async (tenant: TestTenant, env: OpsEnvironment) => {
  const connections = cluster.createConnections({
    requiredSchemaVersion: env.migrations.tenant.latest,
  });
  const work = connections.open(tenant.id, testContext());
  return work.then(
    () => 'usable',
    () => unavailableReason(work),
  );
};

const first = () => added('first', 1, 'CREATE TABLE "first_table" ("n" integer);');

const third = () => added('third', 3, 'CREATE TABLE "third_table" ("n" integer);');

// 上から順に、同じテナントへ適用していく
describe('migration', () => {
  it('2 回目の実行では何も変わらない', async () => {
    const before = await state(a);
    expect(await migrateAll(cluster.env)).toEqual({ migrated: [a.id, b.id], pending: [] });
    expect(await state(a)).toEqual(before);
  });

  it('途中の SQL が失敗すると何も残らず、直して再実行すると完了する', async () => {
    const broken = added(
      'first',
      1,
      'CREATE TABLE "first_table" ("n" integer);--> statement-breakpoint\nSELECT 1 / 0;',
    );
    const before = await state(a);
    const result = await migrateAll(environment([broken], ['first_table']));
    expect(result).toMatchObject({ migrated: [], failed: { tenantId: a.id }, pending: [b.id] });
    expect(await state(a)).toEqual(before);

    const env = environment([first()], ['first_table']);
    expect(await migrateAll(env)).toEqual({ migrated: [a.id, b.id], pending: [] });
    expect(await usable(a, env)).toBe('usable');
  });

  const second = () => added('second', 2, 'CREATE TABLE "second_table" ("n" integer);');
  const both = () => environment([first(), second()], ['first_table', 'second_table']);

  it('片方のテナントだけ失敗すると、そのテナントだけが使えない', async () => {
    // b にだけ同じ名前の table があるので、失敗する
    await b.ops.query('CREATE TABLE public.second_table (n integer)');
    const env = both();
    const before = await state(b);
    const result = await migrateAll(env);
    expect(result).toMatchObject({ migrated: [a.id], failed: { tenantId: b.id }, pending: [] });
    expect((await state(b))?.version).toBe(before?.version);
    expect(await usable(a, env)).toBe('usable');
    expect(await usable(b, env)).toBe('schema_outdated');

    await b.ops.query('DROP TABLE public.second_table');
    expect(await migrateAll(env)).toEqual({ migrated: [a.id, b.id], pending: [] });
    expect(await usable(b, env)).toBe('usable');
  });

  it('区分のない table を作る migration は、利用できる版にならない', async () => {
    const env = environment([first(), second(), third()], ['first_table', 'second_table']);
    const result = await migrateAll(env);
    expect(result).toMatchObject({ migrated: [], failed: { tenantId: a.id } });
    expect(await usable(a, env)).toBe('schema_outdated');
    // 後のテストのために、区分を付けて完了させる
    const fixed = environment(
      [first(), second(), third()],
      ['first_table', 'second_table', 'third_table'],
    );
    expect(await migrateAll(fixed)).toEqual({ migrated: [a.id, b.id], pending: [] });
  });

  /** first_table を lock して migrate する。release が返ったら lock を外す */
  const withLocked = async (
    tenant: TestTenant,
    sql: string,
    release: (running: Promise<unknown>, locker: pg.Client) => Promise<unknown>,
  ) => {
    const locker = await cluster.connect({
      user: cluster.env.names.opsUser,
      password: (await cluster.env.secrets.get(opsPasswordName)) ?? '',
      database: tenant.database,
    });
    await locker.query('BEGIN');
    await locker.query('LOCK TABLE public.first_table IN ACCESS EXCLUSIVE MODE');
    const env = environment(
      [...applied(), added('locked', 4, sql)],
      ['first_table', 'second_table', 'third_table'],
    );
    const running = migrateAll(env);
    try {
      await release(running, locker);
    } finally {
      await locker.query('COMMIT');
    }
    return running;
  };

  it('lock が空かなければ、やり直した後に失敗する', async () => {
    const before = await state(a);
    const started = performance.now();
    // 失敗して返るまで、lock を外さない
    const result = await withLocked(
      a,
      'ALTER TABLE "first_table" ADD COLUMN "x" integer;',
      (running) => running,
    );
    expect(result).toMatchObject({ migrated: [], failed: { tenantId: a.id } });
    expect(await codeOf(Promise.reject(result.failed?.error as Error))).toBe('55P03');
    // 3 秒の待ちが 6 回と、1 秒の間隔が 5 回
    expect(performance.now() - started).toBeGreaterThan(20_000);
    expect(await state(a)).toEqual(before);
  }, 60_000);

  it('途中で lock が空けば、やり直して完了する', async () => {
    const result = await withLocked(
      a,
      'ALTER TABLE "first_table" ADD COLUMN "x" integer;',
      async (running, locker) => {
        let finished = false;
        const finish = () => (finished = true);
        void running.then(finish, finish);
        await waitFor('lock の待ち', async () => {
          const waiting = await locker.query(
            `SELECT 1 FROM pg_locks WHERE NOT granted AND relation = 'public.first_table'::regclass
               AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
          );
          return finished || waiting.rows.length > 0;
        });
        // 1 回目の待ち(3 秒)が時間切れになってから外す
        await sleep(4_000);
      },
    );
    expect(result).toEqual({ migrated: [a.id, b.id], pending: [] });
  });

  const applied = () => [first(), second(), third()];
  const tables = ['first_table', 'second_table', 'third_table'];

  it('古い日時の migration を後から足すと失敗する', async () => {
    const before = await state(a);
    const late = added('late', -1, 'CREATE TABLE "late_table" ("n" integer);');
    const env = environment([...applied(), late], [...tables, 'late_table']);
    const result = await migrateAll(env);
    expect(String(result.failed?.error)).toContain('一致しません');
    expect((await state(a))?.history).toBe(before?.history);
  });

  it('適用済みの file を書き換えると失敗する', async () => {
    const env = environment(applied(), tables);
    const directory = env.migrations.tenant.directory;
    appendFileSync(join(directory, `${first().tag}.sql`), '\n-- 書き換え');
    env.migrations.tenant = loadMigrations(directory);
    const result = await migrateAll(env);
    expect(String(result.failed?.error)).toContain('一致しません');
  });

  it('適用済みより古い version の ops は失敗する', async () => {
    const result = await migrateAll(cluster.env);
    expect(String(result.failed?.error)).toContain('一致しません');
  });

  it('日時が journal の順に増えない、file と journal が合わない場合は読み込めない', () => {
    const directory = copyMigrations(base().directory, [added('same', 0, 'SELECT 1;')]);
    directories.push(directory);
    expect(() => loadMigrations(directory)).toThrow('日時が順に');

    const unlisted = copyMigrations(base().directory);
    directories.push(unlisted);
    appendFileSync(join(unlisted, '99_unlisted.sql'), 'SELECT 1;');
    expect(() => loadMigrations(unlisted)).toThrow('journal が一致しません');

    const missing = copyMigrations(base().directory);
    directories.push(missing);
    const [file = ''] = readdirSync(missing).filter((name) => name.endsWith('.sql'));
    rmSync(join(missing, file));
    expect(() => loadMigrations(missing)).toThrow(file);
  });
});
