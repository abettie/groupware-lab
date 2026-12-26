import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';

/** created_at を付けない table(data-model.md 3.2) */
const WITHOUT_CREATED_AT = ['survey_targets', 'survey_responses', 'survey_answers'];
/** jsonb を使ってよい列(data-model.md 3.1) */
const JSONB_COLUMNS = ['audit_logs.detail', 'control_audit_logs.detail', 'tenants.initial_admin'];

let cluster: TestCluster;
let tenant: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1);
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
});

afterAll(() => cluster.close());

const COLUMNS = `SELECT c.relname || '.' || a.attname AS name, c.relname AS table, a.attname AS column,
    format_type(a.atttypid, a.atttypmod) AS type
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')`;

/** 違反の一覧を返す問い合わせ */
const RULES = {
  '日時は timestamptz(3)': `SELECT name FROM (${COLUMNS}) columns
    WHERE type LIKE 'timestamp%' AND type <> 'timestamp(3) with time zone'`,
  'enum を使わない': `SELECT typname AS name FROM pg_type
    WHERE typtype = 'e' AND typnamespace = 'public'::regnamespace`,
  '外部キーは ON DELETE を指定しない': `SELECT conname AS name FROM pg_constraint
    WHERE contype = 'f' AND connamespace = 'public'::regnamespace
      AND (confdeltype <> 'a' OR confupdtype <> 'a')`,
  '制約の名前は {table}_{内容}_{種類}': `SELECT con.conname AS name
    FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
    WHERE con.connamespace = 'public'::regnamespace AND con.contype IN ('p', 'u', 'f', 'c', 'x')
      AND NOT (con.contype = 'p' AND cardinality(con.conkey) = 1 AND con.conname = c.relname || '_pkey')
      AND con.conname !~ ('^' || c.relname || '_[a-z0-9_]+_' || CASE con.contype
        WHEN 'p' THEN 'pk' WHEN 'u' THEN 'uq' WHEN 'f' THEN 'fk' WHEN 'c' THEN 'ck' ELSE 'ex' END
        || '$')`,
  'index の名前は {table}_{内容}_ix か _uq': `SELECT i.relname AS name
    FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid JOIN pg_class c ON c.oid = x.indrelid
    WHERE c.relnamespace = 'public'::regnamespace
      AND NOT EXISTS (SELECT FROM pg_constraint WHERE conindid = i.oid)
      AND i.relname !~ ('^' || c.relname || '_[a-z0-9_]+_(ix|uq)$')`,
};

describe.each(['control', 'tenant'])('%s の schema', (placement) => {
  const client = () =>
    placement === 'control' ? cluster.ops(cluster.env.names.controlDatabase) : tenant.ops;
  const names = async (statement: string) => {
    const result = await (await client()).query<{ name: string }>(statement);
    return result.rows.map((row) => row.name);
  };

  it.each(Object.entries(RULES))('%s', async (_, statement) => {
    expect(await names(statement)).toEqual([]);
  });

  it('jsonb は許可した列だけ', async () => {
    const columns = await names(`SELECT name FROM (${COLUMNS}) columns WHERE type = 'jsonb'`);
    expect(columns.filter((name) => !JSONB_COLUMNS.includes(name))).toEqual([]);
  });

  it('created_at がある', async () => {
    const tables = await names(`SELECT DISTINCT "table" AS name FROM (${COLUMNS}) columns
      WHERE "table" NOT IN (SELECT "table" FROM (${COLUMNS}) c WHERE "column" = 'created_at')`);
    expect(tables.filter((name) => !WITHOUT_CREATED_AT.includes(name))).toEqual([]);
  });
});
