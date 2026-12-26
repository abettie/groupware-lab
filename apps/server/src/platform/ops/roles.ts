import pg from 'pg';
import { generatePassword, type SecretStore } from '../secrets/index.ts';
import { scramVerifier } from './scram.ts';

const { escapeIdentifier: id, escapeLiteral: literal } = pg;

/** 保管した password を返す。なければ作って保管する */
export async function ensureSecret(secrets: SecretStore, name: string): Promise<string> {
  const existing = await secrets.get(name);
  if (existing !== undefined) return existing;
  const password = generatePassword();
  await secrets.create(name, password);
  return password;
}

export async function roleExists(client: pg.Client, role: string): Promise<boolean> {
  const result = await client.query('SELECT FROM pg_roles WHERE rolname = $1', [role]);
  return result.rows.length > 0;
}

/**
 * LOGIN の role を作り、password を保管値にそろえる。
 * 保管 → role の順なので、途中で落ちても再実行でそろう
 */
export async function ensureRole(
  client: pg.Client,
  secrets: SecretStore,
  role: { name: string; secretName: string; attributes: string; createOnly?: string },
): Promise<void> {
  const password = literal(scramVerifier(await ensureSecret(secrets, role.secretName)));
  const exists = await roleExists(client, role.name);
  // createOnly の属性は、superuser でないと ALTER に書けない
  const attributes = exists ? role.attributes : `${role.attributes} ${role.createOnly ?? ''}`;
  await client.query(
    `${exists ? 'ALTER' : 'CREATE'} ROLE ${id(role.name)} LOGIN ${attributes} PASSWORD ${password}`,
  );
}

/**
 * アプリ用の user を作るか、password、属性、設定を元に戻す。
 * user は自分の password と設定を変えられるので、ops のたびに通す
 */
export async function ensureAppRole(
  client: pg.Client,
  secrets: SecretStore,
  name: string,
  secretName: string,
): Promise<void> {
  await ensureRole(client, secrets, {
    name,
    secretName,
    attributes: 'NOCREATEDB NOCREATEROLE NOINHERIT CONNECTION LIMIT 40',
    createOnly: 'NOSUPERUSER NOREPLICATION NOBYPASSRLS',
  });
  await client.query(`ALTER ROLE ${id(name)} RESET ALL`);
  // DB ごとの設定は、上の RESET ALL では消えない
  const configured = await client.query<{ database: string }>(
    `SELECT d.datname AS database FROM pg_db_role_setting s
     JOIN pg_database d ON d.oid = s.setdatabase
     WHERE s.setrole = $1::regrole`,
    [name],
  );
  for (const { database } of configured.rows) {
    await client.query(`ALTER ROLE ${id(name)} IN DATABASE ${id(database)} RESET ALL`);
  }
}

/**
 * アプリ用の user だけが接続できる DB を用意する。接続を閉じたまま作るので、
 * PUBLIC の権限を外す前にほかの user が入ることはない。途中で落ちても再実行でそろう
 */
export async function ensureDatabase(
  client: pg.Client,
  database: string,
  opsUser: string,
  appUser: string,
): Promise<void> {
  const result = await client.query<{ owner: string }>(
    'SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1',
    [database],
  );
  const owner = result.rows[0]?.owner;
  if (owner !== undefined && owner !== opsUser) {
    throw new Error(`既存の DB の所有者が ops 用の user ではありません: ${database}`);
  }
  if (owner === undefined) {
    await client.query(
      `CREATE DATABASE ${id(database)} TEMPLATE template0 ALLOW_CONNECTIONS false`,
    );
  }
  await client.query(`REVOKE ALL ON DATABASE ${id(database)} FROM PUBLIC`);
  await client.query(`GRANT CONNECT ON DATABASE ${id(database)} TO ${id(appUser)}`);
  await client.query(`ALTER DATABASE ${id(database)} ALLOW_CONNECTIONS true`);
}
