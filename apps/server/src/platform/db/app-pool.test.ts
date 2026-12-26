import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import { createAppPool, type AppPool } from './app-pool.ts';
import { DbConnectTimeoutError } from './connect-timeout.ts';
import { createTenantDb } from './scoped-db.ts';
import { APP_LIMITS } from './server.ts';

const sockets = new Set<Socket>();
const servers: Server[] = [];
const pools: AppPool[] = [];

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(pools.splice(0).map((pool) => pool.end()));
  for (const server of servers.splice(0)) server.close();
});

/** PostgreSQL の message(種類、長さ、本文) */
const message = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};
/** 認証の成功と、query を待つ状態 */
const READY = Buffer.concat([message('R', Buffer.alloc(4)), message('Z', Buffer.from('I'))]);

/** 応答しない server。greets なら接続は完了させ、query にだけ応答しない */
async function silentServer(greets: boolean) {
  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('data', () => {
      if (greets) socket.write(READY);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' ? (address?.port ?? 0) : 0;

  const pool = createAppPool({
    server: { host: '127.0.0.1', port, tls: 'disabled' },
    user: 'app',
    database: 'app',
    password: () => Promise.resolve('unused'),
    max: 1,
    limits: { connectionTimeoutMillis: 300, query_timeout: 300 },
  });
  pools.push(pool);
  return { pool, connections: () => connections };
}

const tenantId = '00000000-0000-4000-8000-000000000000';

describe('応答しない DB', () => {
  it('アプリの接続は、statement_timeout より後に時間切れになり、keepalive を使う', () => {
    expect(APP_LIMITS.query_timeout).toBeGreaterThan(APP_LIMITS.statement_timeout);
    expect(APP_LIMITS.keepAlive).toBe(true);
  });

  it('接続は時間切れになり、枠が空く', async () => {
    const { pool, connections } = await silentServer(false);
    await expect(pool.connect()).rejects.toThrow(DbConnectTimeoutError);
    await expect(pool.connect()).rejects.toThrow(DbConnectTimeoutError);
    expect(connections()).toBe(2);
  });

  it('pool の空き待ちの時間切れを区別する', async () => {
    const { pool, connections } = await silentServer(true);
    const held = await pool.connect();
    held.on('error', () => {});

    await expect(pool.connect()).rejects.toThrow(DbConnectTimeoutError);
    expect(connections()).toBe(1);
    held.release(true);
  });

  it('ほかの接続の失敗は、そのまま投げる', async () => {
    const server = createServer((socket) => socket.destroy());
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const pool = createAppPool({
      server: { host: '127.0.0.1', port, tls: 'disabled' },
      user: 'app',
      database: 'app',
      password: () => Promise.resolve('unused'),
      max: 1,
    });
    pools.push(pool);

    const error = await pool.connect().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(DbConnectTimeoutError);
  });

  it.each([
    ['query', (db: ReturnType<typeof createTenantDb>) => db.execute(sql`SELECT 1`)],
    [
      'transaction',
      (db: ReturnType<typeof createTenantDb>) => db.transaction((tx) => tx.execute(sql`SELECT 1`)),
    ],
  ])('%s は時間切れになり、接続を捨てて枠が空く', async (_, run) => {
    const { pool, connections } = await silentServer(true);
    const db = createTenantDb(pool, tenantId);
    const started = performance.now();
    await expect(run(db)).rejects.toThrow();
    await expect(run(db)).rejects.toThrow();
    // 1 回の時間切れだけで失敗し、次は新しい接続を使う
    expect(performance.now() - started).toBeLessThan(1_500);
    expect(connections()).toBe(2);
  });
});
