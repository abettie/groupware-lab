import pg from 'pg';
import { controlPasswordName, opsPasswordName } from '../secrets/index.ts';
import { withClient, withLock, withOps } from './connect.ts';
import { setUpControlDatabase } from './databases.ts';
import type { OpsEnvironment } from './environment.ts';
import { ensureAppRole, ensureDatabase, ensureRole } from './roles.ts';

const { escapeIdentifier: id } = pg;

/** 環境を作る。何度実行しても同じ結果になる。master を使うのはここだけ */
export async function bootstrap(
  env: OpsEnvironment,
  master: { user: string; password: string },
): Promise<void> {
  const { names } = env;
  await withClient(env.server, { ...master, database: 'postgres' }, (client) =>
    withLock(client, async () => {
      // 既定では、どの user も接続できる。自分が所有する DB(postgres、template1 など)を閉じる
      const owned = await client.query<{ name: string }>(
        `SELECT datname AS name FROM pg_database WHERE pg_get_userbyid(datdba) = current_user`,
      );
      for (const { name } of owned.rows) {
        await client.query(`REVOKE CONNECT, TEMPORARY ON DATABASE ${id(name)} FROM PUBLIC`);
      }
      await ensureRole(client, env.secrets, {
        name: names.opsUser,
        secretName: opsPasswordName,
        attributes: 'CREATEDB CREATEROLE',
        createOnly: 'NOSUPERUSER',
      });
      await client.query(`GRANT CONNECT ON DATABASE postgres TO ${id(names.opsUser)}`);

      await withOps(env, 'postgres', async (ops) => {
        await ensureAppRole(ops, env.secrets, names.controlAppUser, controlPasswordName);
        await ensureDatabase(ops, names.controlDatabase, names.opsUser, names.controlAppUser);
      });
      // ほかの ops の処理は共通 DB で lock するので、そちらも取る
      await withOps(env, names.controlDatabase, (ops) =>
        withLock(ops, () => setUpControlDatabase(env)),
      );
    }),
  );
}
