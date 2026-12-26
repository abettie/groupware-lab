// schema pgboss の権限。アプリ用の user は、job の登録と実行に要る操作だけができる
import pg from 'pg';

const { escapeIdentifier: id } = pg;

/** pg-boss の table の権限。ここにない table には権限を与えない。UPDATE は下の列だけ */
export const pgbossTables: Readonly<Record<string, string>> = {
  version: 'SELECT',
  queue: 'SELECT, INSERT',
  schedule: 'SELECT',
  // 親の table。更新と削除は、実体の job_common に行う
  job: 'SELECT, INSERT',
  job_common: 'SELECT, INSERT, UPDATE, DELETE',
  job_dependency: 'SELECT, DELETE',
  instance: 'SELECT, DELETE',
};

/** UPDATE できる列。worker の pg-boss が書く列だけ。定義と設定の列は変えられない */
export const pgbossUpdateColumns: Readonly<Record<string, readonly string[]>> = {
  // 定期実行と依存関係の処理の、実行した時刻
  version: ['cron_on', 'flow_on'],
  // 担当の確保、件数の記録、保存期間の処理
  queue: [
    'monitor_claim_on',
    'monitor_on',
    'maintain_on',
    'deferred_count',
    'blocked_count',
    'queued_count',
    'ready_count',
    'active_count',
    'failed_count',
    'total_count',
    'retained_count',
    'retained_on',
    'singletons_active',
    'ready_history',
  ],
  schedule: ['sent_on', 'last_job_id', 'kind'],
  // 古い行の掃除は SELECT ... FOR UPDATE を使うので、1 列の UPDATE が要る
  instance: ['stopped_on'],
};

export const pgbossFunctions: readonly string[] = ['job_now()', 'create_queue(text, jsonb)'];

/** transaction の中で呼ぶ */
export async function applyPgbossGrants(client: pg.Client, appUser: string): Promise<void> {
  const from = `FROM PUBLIC, ${id(appUser)}`;
  await client.query(`REVOKE ALL ON SCHEMA pgboss ${from}`);
  for (const kind of ['TABLES', 'SEQUENCES', 'FUNCTIONS']) {
    await client.query(`REVOKE ALL ON ALL ${kind} IN SCHEMA pgboss ${from}`);
  }
  await client.query(`GRANT USAGE ON SCHEMA pgboss TO ${id(appUser)}`);
  for (const [table, privileges] of Object.entries(pgbossTables)) {
    await client.query(`GRANT ${privileges} ON TABLE pgboss.${id(table)} TO ${id(appUser)}`);
  }
  for (const [table, columns] of Object.entries(pgbossUpdateColumns)) {
    const list = columns.map((column) => id(column)).join(', ');
    await client.query(`GRANT UPDATE (${list}) ON TABLE pgboss.${id(table)} TO ${id(appUser)}`);
  }
  for (const name of pgbossFunctions) {
    await client.query(`GRANT EXECUTE ON FUNCTION pgboss.${name} TO ${id(appUser)}`);
  }
}

/** 所有者以外の権限が、上の表と過不足なく一致することを調べる */
export async function inspectPgbossGrants(client: pg.Client, appUser: string): Promise<string[]> {
  // acl が null の object は、既定の権限(function は PUBLIC が実行できる)
  const result = await client.query<{ name: string }>(
    `WITH acls AS (
       SELECT 'schema' AS name, nspowner AS owner,
         aclexplode(COALESCE(nspacl, acldefault('n', nspowner))) AS acl
       FROM pg_namespace WHERE nspname = 'pgboss'
       UNION ALL
       SELECT relname, relowner,
         aclexplode(COALESCE(relacl, acldefault(CASE relkind WHEN 'S' THEN 's'::"char" ELSE 'r' END, relowner)))
       FROM pg_class
       WHERE relnamespace = to_regnamespace('pgboss') AND relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       UNION ALL
       SELECT c.relname || '.' || a.attname, c.relowner, aclexplode(a.attacl)
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = to_regnamespace('pgboss')
       UNION ALL
       SELECT p.proname || '(' || oidvectortypes(p.proargtypes) || ')', proowner,
         aclexplode(COALESCE(proacl, acldefault('f', proowner)))
       FROM pg_proc p WHERE pronamespace = to_regnamespace('pgboss')
     )
     SELECT name || ' ' || (acl).privilege_type || ' -> ' ||
       CASE (acl).grantee WHEN 0 THEN 'PUBLIC' WHEN $1::regrole THEN 'app'
         ELSE pg_get_userbyid((acl).grantee) END AS name
     FROM acls WHERE (acl).grantee <> owner`,
    [appUser],
  );
  const expected = new Set([
    'schema USAGE -> app',
    ...Object.entries(pgbossTables).flatMap(([table, privileges]) =>
      privileges.split(', ').map((privilege) => `${table} ${privilege} -> app`),
    ),
    ...Object.entries(pgbossUpdateColumns).flatMap(([table, columns]) =>
      columns.map((column) => `${table}.${column} UPDATE -> app`),
    ),
    ...pgbossFunctions.map((name) => `${name} EXECUTE -> app`),
  ]);
  const actual = new Set(result.rows.map((row) => row.name));
  return [
    ...[...actual]
      .filter((name) => !expected.has(name))
      .map((name) => `pgboss に余分な権限がある: ${name}`),
    ...[...expected]
      .filter((name) => !actual.has(name))
      .map((name) => `pgboss の権限が足りない: ${name}`),
  ];
}
