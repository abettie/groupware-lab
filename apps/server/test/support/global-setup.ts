import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import type { DbServer } from '../../src/platform/config/index.ts';
import { clientConfig } from '../../src/platform/db/internal.ts';

export interface TestDatabaseServer {
  server: DbServer;
  /** bootstrap と後片付けだけに使う */
  master: { user: string; password: string };
  /** この実行で作る user と DB の名前の先頭 */
  prefix: string;
}

declare module 'vitest' {
  interface ProvidedContext {
    database: TestDatabaseServer;
  }
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} がありません。npm run local -- exec --ops -- npm run test:db で実行してください`,
    );
  }
  return value;
}

const { escapeIdentifier: id } = pg;

/** prefix の付く user と DB をすべて消す */
async function cleanUp({ server, master, prefix }: TestDatabaseServer) {
  const client = new pg.Client(clientConfig(server, { ...master, database: 'postgres' }));
  await client.connect();
  try {
    // 並行する別の実行の bootstrap と、postgres の権限の変更が重ならないようにする(ops と同じ lock)
    await client.query(`SELECT pg_advisory_lock(hashtext('groupware-lab:ops'))`);
    const roles = async () => {
      const result = await client.query<{ name: string }>(
        'SELECT rolname AS name FROM pg_roles WHERE starts_with(rolname, $1)',
        [prefix],
      );
      return result.rows.map((row) => row.name);
    };
    for (const ops of (await roles()).filter((name) => name.endsWith('_ops'))) {
      // ops が作った DB と role は、ops になって消す
      await client.query(`GRANT ${id(ops)} TO CURRENT_USER WITH INHERIT FALSE, SET TRUE`);
      await client.query(`SET ROLE ${id(ops)}`);
      const databases = await client.query<{ name: string }>(
        'SELECT datname AS name FROM pg_database WHERE pg_get_userbyid(datdba) = $1',
        [ops],
      );
      for (const { name } of databases.rows) {
        await client.query(`DROP DATABASE ${id(name)}`);
      }
      const created = await client.query<{ name: string }>(
        `SELECT pg_get_userbyid(roleid) AS name FROM pg_auth_members
         WHERE member = $1::regrole AND admin_option`,
        [ops],
      );
      for (const { name } of created.rows) await client.query(`DROP ROLE ${id(name)}`);
      await client.query('RESET ROLE');
      await client.query(`REVOKE CONNECT ON DATABASE postgres FROM ${id(ops)}`);
      await client.query(`DROP ROLE ${id(ops)}`);
    }
    for (const name of await roles()) await client.query(`DROP ROLE ${id(name)}`);
  } finally {
    await client.end();
  }
}

export default function setup(project: TestProject) {
  const caFile = process.env['PGSSLROOTCERT'];
  const database: TestDatabaseServer = {
    server: {
      host: required('PGHOST'),
      port: Number(required('PGPORT')),
      tls: caFile ? { ca: readFileSync(caFile, 'utf8') } : 'disabled',
    },
    master: { user: required('PGUSER'), password: required('PGPASSWORD') },
    prefix: `gwt_${randomBytes(4).toString('hex')}`,
  };
  project.provide('database', database);
  // 各 file が作ったものは、最後にまとめて消す
  return () => cleanUp(database);
}
