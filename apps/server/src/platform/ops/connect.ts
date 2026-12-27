import pg from 'pg';
import type { DbServer } from '../config/index.ts';
import { APP_LIMITS, clientConfig } from '../db/internal.ts';
import { opsPasswordName } from '../secrets/index.ts';
import type { OpsEnvironment } from './environment.ts';

/** 同時に実行された ops を待つ時間と、ほかの lock を待つ時間 */
const ADVISORY_WAIT = '60s';
const LOCK_TIMEOUT = '3s';

export async function withClient<T>(
  server: DbServer,
  login: { user: string; password: string; database: string },
  run: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({
    ...clientConfig(server, login),
    connectionTimeoutMillis: 10_000,
    // lock を持って待つ接続が、途中で切られないようにする
    keepAlive: APP_LIMITS.keepAlive,
  });
  // 切断は query の失敗で分かる
  client.on('error', () => {});
  await client.connect();
  try {
    await client.query(`SET lock_timeout = '${LOCK_TIMEOUT}'`);
    return await run(client);
  } finally {
    await client.end();
  }
}

export async function opsPassword(env: OpsEnvironment): Promise<string> {
  const password = await env.secrets.get(opsPasswordName);
  if (password === undefined) {
    throw new Error('ops 用の password がありません。先に bootstrap を実行してください');
  }
  return password;
}

/** ops 用の user で接続する */
export async function withOps<T>(
  env: OpsEnvironment,
  database: string,
  run: (client: pg.Client) => Promise<T>,
): Promise<T> {
  const password = await opsPassword(env);
  return withClient(env.server, { user: env.names.opsUser, password, database }, run);
}

/** session の advisory lock で、ops の同時実行を防ぐ。接続を閉じれば外れる */
export async function withLock<T>(client: pg.Client, run: () => Promise<T>): Promise<T> {
  await client.query(`SET lock_timeout = '${ADVISORY_WAIT}'`);
  await client.query(`SELECT pg_advisory_lock(hashtext('groupware-lab:ops'))`);
  await client.query(`SET lock_timeout = '${LOCK_TIMEOUT}'`);
  try {
    return await run();
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext('groupware-lab:ops'))`);
  }
}

/**
 * provision を同時に 1 つにする。実行中のものがあれば、待たずに undefined を返す。
 * withLock の lock は、この後に取る(逆の順で取らない)
 */
export async function tryWithProvisionLock<T>(
  client: pg.Client,
  run: () => Promise<T>,
): Promise<{ value: T } | undefined> {
  const key = `hashtext('groupware-lab:ops:provision')`;
  const result = await client.query<{ locked: boolean }>(
    `SELECT pg_try_advisory_lock(${key}) AS locked`,
  );
  if (!result.rows[0]?.locked) return undefined;
  try {
    return { value: await run() };
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${key})`);
  }
}
