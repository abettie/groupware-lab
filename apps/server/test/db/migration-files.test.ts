import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import controlConfig from '../../drizzle.control.config.ts';
import tenantConfig from '../../drizzle.tenant.config.ts';
import { loadMigrations } from '../../src/platform/db/internal.ts';
import { migrateDatabase } from '../../src/platform/ops/migrate.ts';
import { createTestCluster, type TestCluster } from '../support/cluster.ts';
import { copyMigrations } from '../support/migrations.ts';

const appDirectory = fileURLToPath(new URL('../..', import.meta.url));
const git = (...args: string[]) =>
  execFileSync('git', ['-C', appDirectory, ...args], { encoding: 'utf8' });

let cluster: TestCluster;
const temporary = mkdtempSync(join(tmpdir(), 'gwt-master-'));

beforeAll(async () => {
  cluster = await createTestCluster();
});

afterAll(async () => {
  rmSync(temporary, { recursive: true, force: true });
  await cluster.close();
});

/** origin/master の migration を取り出す。まだなければ undefined。ref がなければ失敗する */
function masterMigrations(placement: string) {
  git('rev-parse', '--verify', 'origin/master');
  const root = `apps/server/migrations/${placement}`;
  const files = git('ls-tree', '-r', '--name-only', '--full-tree', 'origin/master', '--', root)
    .split('\n')
    .filter(Boolean);
  if (files.length === 0) return undefined;
  for (const file of files) {
    const target = join(temporary, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, git('show', `origin/master:${file}`));
  }
  return loadMigrations(join(temporary, root));
}

const CATALOG = ['public', 'pgboss']
  .flatMap((schema) => [
    `SELECT c.relname, c.relkind, a.attname, format_type(a.atttypid, a.atttypmod) AS type,
     a.attnotnull, pg_get_expr(d.adbin, d.adrelid) AS default
   FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
   WHERE c.relnamespace = to_regnamespace('${schema}') ORDER BY 1, 3`,
    `SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint
   WHERE connamespace = to_regnamespace('${schema}') ORDER BY 1, 2`,
    `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = '${schema}' ORDER BY 1`,
    `SELECT oid::regprocedure::text AS name, md5(prosrc) AS body FROM pg_proc
   WHERE pronamespace = to_regnamespace('${schema}') ORDER BY 1`,
  ])
  .concat([
    'SELECT extname, extversion FROM pg_extension ORDER BY 1',
    'SELECT pg_get_triggerdef(oid) AS definition FROM pg_trigger WHERE NOT tgisinternal ORDER BY 1',
  ]);

/** 空の DB を作って順に適用し、catalog を返す */
async function catalogAfter(...steps: ReturnType<typeof loadMigrations>[]) {
  const { opsUser } = cluster.env.names;
  const name = `${opsUser}_${String(Math.random()).slice(2, 10)}`;
  const admin = await cluster.ops(cluster.env.names.controlDatabase);
  await admin.query(`CREATE DATABASE ${name} TEMPLATE template0 ALLOW_CONNECTIONS false`);
  await admin.query(`REVOKE ALL ON DATABASE ${name} FROM PUBLIC`);
  await admin.query(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`);
  const client = await cluster.ops(name);
  for (const migrations of steps) await migrateDatabase(client, migrations);
  const rows: unknown[] = [];
  for (const statement of CATALOG) rows.push((await client.query(statement)).rows);
  return rows;
}

describe.each([
  ['control', controlConfig],
  ['tenant', tenantConfig],
] as const)('%s の migration', (placement, config) => {
  const current = () => cluster.env.migrations[placement];

  it('master にある file が、そのまま先頭に残っている', () => {
    const master = masterMigrations(placement)?.entries ?? [];
    expect(current().entries.slice(0, master.length)).toEqual(master);
  });

  it('空の DB への全適用と、master の状態への追加適用が同じ結果になる', async () => {
    const master = masterMigrations(placement);
    const fresh = await catalogAfter(current());
    const upgraded = await catalogAfter(...(master ? [master, current()] : [current()]));
    expect(upgraded).toEqual(fresh);
  });

  it('schema の定義と migration にずれがない', () => {
    const copy = copyMigrations(current().directory);
    try {
      const file = join(temporary, `${placement}.config.json`);
      // drizzle-kit は out を相対 path で受け取る
      writeFileSync(file, JSON.stringify({ ...config, out: relative(appDirectory, copy) }));
      const before = readdirSync(copy);
      const output = execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL('bin.cjs', import.meta.resolve('drizzle-kit'))),
          'generate',
          `--config=${relative(appDirectory, file)}`,
        ],
        { cwd: appDirectory, encoding: 'utf8' },
      );
      expect(output).toContain('No schema changes');
      expect(readdirSync(copy)).toEqual(before);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
