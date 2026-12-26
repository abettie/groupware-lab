import type pg from 'pg';
import { inspectPgbossGrants } from './pgboss-grants.ts';

/**
 * 接続中の DB の分離を調べ、違反の一覧を返す。
 * 同時に作られ、消される DB と role があるので、権限の確認には名前ではなく oid を使う
 */
export async function inspect(
  client: pg.Client,
  users: { appUser: string; opsUser: string },
): Promise<string[]> {
  const { appUser, opsUser } = users;
  const violations: string[] = [];
  const add = async (label: string, sql: string, values: unknown[] = [appUser]) => {
    const result = await client.query<{ name: string }>(sql, values);
    violations.push(...result.rows.map((row) => `${label}: ${row.name}`));
  };

  await add(
    'ほかの user がこの DB に接続できる',
    `SELECT rolname AS name FROM pg_roles
     WHERE rolcanlogin AND NOT rolsuper AND rolname <> ALL ($1)
       AND has_database_privilege(oid, current_database(), 'CONNECT')`,
    [[appUser, opsUser]],
  );
  await add(
    'アプリ用の user の属性が正しくない',
    `SELECT rolname AS name FROM pg_roles
     WHERE rolname = $1 AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication
       OR rolbypassrls OR rolinherit OR NOT rolcanlogin OR rolconnlimit <> 40)`,
  );
  await add(
    'アプリ用の user がほかの role に所属している',
    `SELECT pg_get_userbyid(roleid) AS name FROM pg_auth_members
     WHERE member = $1::regrole`,
  );
  await add(
    'アプリ用の user がほかの DB に接続できる',
    `SELECT datname AS name FROM pg_database
     WHERE datallowconn AND datname <> current_database()
       AND has_database_privilege($1, oid, 'CONNECT')`,
  );
  await add(
    'public に所有者とアプリ用の user 以外の権限がある',
    `WITH acls AS (
       SELECT nspname::text AS name, nspowner AS owner, (aclexplode(nspacl)).grantee
       FROM pg_namespace WHERE nspname = 'public'
       UNION ALL
       SELECT relname, relowner, (aclexplode(relacl)).grantee
       FROM pg_class WHERE relnamespace = 'public'::regnamespace
       UNION ALL
       SELECT c.relname || '.' || a.attname, c.relowner, (aclexplode(a.attacl)).grantee
       FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relnamespace = 'public'::regnamespace
     )
     SELECT name || ' -> ' || CASE grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(grantee) END
       AS name
     FROM acls WHERE grantee <> owner AND grantee <> $1::regrole`,
  );
  await add(
    'アプリ用の user が DB に作成できる',
    `SELECT privilege AS name FROM unnest(ARRAY['CREATE', 'TEMPORARY']) AS privilege
     WHERE has_database_privilege($1, current_database(), privilege)`,
  );
  await add(
    'アプリ用の user が schema を使える',
    `SELECT nspname AS name FROM pg_namespace
     WHERE nspname !~ '^pg_' AND nspname <> 'information_schema'
       AND (has_schema_privilege($1, oid, 'CREATE')
         OR (nspname NOT IN ('public', 'pgboss') AND has_schema_privilege($1, oid, 'USAGE')))`,
  );
  // 定義した user の権限で動くので、分離を迂回できる。extension のものも含める
  await add(
    'SECURITY DEFINER の function がある',
    `SELECT p.oid::regprocedure::text AS name
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.prosecdef AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`,
    [],
  );
  // 使わない機能。table の権限の外で、データを置いたり権限を広げたりできる
  await add('large object がある', 'SELECT oid::text AS name FROM pg_largeobject_metadata', []);
  await add(
    '既定の権限(ALTER DEFAULT PRIVILEGES)がある',
    'SELECT pg_get_userbyid(defaclrole) AS name FROM pg_default_acl',
    [],
  );
  violations.push(...(await inspectPgbossGrants(client, appUser)));
  return violations;
}
