import { AsyncLocalStorage } from 'node:async_hooks';
import { is, SQL } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { AppPool } from './app-pool.ts';
import { assertContext } from './context-registry.ts';
import type { ControlDb, ControlTx, TenantDb, TenantTx } from './scoped-types.ts';

type Method = (...args: unknown[]) => unknown;
type Send = (config: pg.QueryConfig, values?: unknown[]) => Promise<pg.QueryResult>;

const METHODS = [
  'select',
  'selectDistinct',
  'selectDistinctOn',
  'insert',
  'update',
  'delete',
  '$with',
  'with',
  '$count',
] as const satisfies (keyof NodePgDatabase)[];

interface Scope {
  kind: 'tenant-db' | 'tenant-tx' | 'control-db' | 'control-tx';
  tenantId: string | undefined;
}

/** この file で作った object だけを持つ。複製や偽造した object は通らない */
const scopes = new WeakMap<object, Scope>();

/** db と tx ごとの、SQL の文字列を送る関数。raw.ts だけが使う */
const senders = new WeakMap<object, Send>();

export function senderOf(target: object): Send {
  const send = senders.get(target);
  if (!send) throw new Error('db か transaction ではありません');
  return send;
}

/** tx ごとの、commit した後に呼ぶ処理 */
const commitHooks = new WeakMap<object, (() => void)[]>();

/** commit が成功した後に fn を呼ぶ。rollback では呼ばない */
export function afterCommit(tx: TenantTx | ControlTx, fn: () => void): void {
  if (!scopes.get(tx)?.kind.endsWith('-tx')) throw new Error('transaction ではありません');
  commitHooks.set(tx, [...(commitHooks.get(tx) ?? []), fn]);
}

/** drizzle には query だけを持つ object を渡し、pool には触れさせない */
function queries(send: Send) {
  // drizzle が使うのは query だけ
  const database = drizzle({ client: { query: send } as unknown as pg.PoolClient });
  const methods = METHODS.map(
    (name) => [name, (Reflect.get(database, name) as Method).bind(database)] as const,
  );
  const execute = (statement: unknown) => {
    if (!is(statement, SQL)) throw new Error('execute には sql`…` だけを渡せます');
    return database.execute(statement);
  };
  return { ...Object.fromEntries(methods), execute };
}

function ignore() {}

async function acquire(pool: AppPool) {
  const client = await pool.connect();
  // 貸し出し中の切断は query の失敗で分かる。event で process を落とさない
  client.on('error', ignore);
  return {
    client,
    /** transaction の外に戻っていない接続は、次の利用者に渡さずに捨てる */
    release: (broken = false) => {
      client.off('error', ignore);
      client.release(broken || client.getTransactionStatus() !== 'I');
    },
  };
}

function createScopedDb(pool: AppPool, prefix: 'tenant' | 'control', tenantId?: string): object {
  /** transaction の中で db を直接使う誤りを見つける。テナントの情報は入れない */
  const running = new AsyncLocalStorage<{ active: boolean }>();
  const assertOutside = () => {
    if (running.getStore()?.active) {
      throw new Error('transaction の中では、db ではなく tx を使ってください');
    }
  };

  const send: Send = async (config, values) => {
    assertOutside();
    const connection = await acquire(pool);
    let failed = true;
    try {
      const result = await connection.client.query(config, values);
      failed = false;
      return result;
    } finally {
      // 失敗の直後は transaction の状態がまだ分からないので、接続を捨てる
      connection.release(failed);
    }
  };

  async function transaction<T>(run: (tx: object) => Promise<T>): Promise<T> {
    assertOutside();
    const { client, release } = await acquire(pool);
    let open = true;
    // server が応答を返さない失敗(時間切れ、切断)の後は、接続を使わずに捨てる
    let broken = false;
    const query: Send = async (config, values) => {
      if (broken) throw new Error('接続が壊れたため、query を実行できません');
      try {
        return await client.query(config, values);
      } catch (error) {
        broken = !(error instanceof pg.DatabaseError);
        throw error;
      }
    };
    // 1 つの接続に query を順に送る
    let last: Promise<unknown> = Promise.resolve();
    const enqueue: Send = (config, values) => {
      const next = last.then(() => query(config, values));
      last = next.catch(ignore);
      return next;
    };
    const sendInTx: Send = async (config, values) => {
      if (!open) throw new Error('終了した transaction の tx は使えません');
      return enqueue(config, values);
    };
    const tx = Object.freeze(queries(sendInTx));
    senders.set(tx, sendInTx);
    scopes.set(tx, { kind: `${prefix}-tx`, tenantId });
    const state = { active: true };
    try {
      await enqueue({ text: 'begin' });
      const result = await running.run(state, () => run(tx));
      open = false;
      const ended = await enqueue({ text: 'commit' });
      // 失敗した query を握りつぶすと、commit は error にならずに rollback される
      if (ended.command === 'ROLLBACK') {
        throw new Error('transaction の中の query が失敗したため、commit できませんでした');
      }
      for (const hook of commitHooks.get(tx) ?? []) hook();
      return result;
    } catch (error) {
      open = false;
      // 失敗しても、transaction の外に戻らない接続は release で捨てる
      await enqueue({ text: 'rollback' }).catch(ignore);
      throw error;
    } finally {
      state.active = false;
      release(broken);
    }
  }

  const db = Object.freeze({ ...queries(send), transaction });
  scopes.set(db, { kind: `${prefix}-db`, tenantId });
  senders.set(db, send);
  return db;
}

export function createTenantDb(pool: AppPool, tenantId: string): TenantDb {
  return createScopedDb(pool, 'tenant', tenantId) as TenantDb;
}

export function createControlDb(pool: AppPool): ControlDb {
  return createScopedDb(pool, 'control') as ControlDb;
}

/** db が、このテナントのものであることを確かめる。TenantContext を作るときに使う */
export function assertTenantDb(db: TenantDb, tenantId: string): void {
  const scope = scopes.get(db);
  if (scope?.kind !== 'tenant-db' || scope.tenantId !== tenantId) {
    throw new Error('db とテナントが一致しません');
  }
}

/** ctx と tx が同じテナントのものであることを確かめる。job の登録や監査ログで使う */
export function assertSameTenant(
  ctx: { readonly tenant: { readonly id: string }; readonly db: TenantDb },
  tx: TenantTx,
): void {
  assertContext(ctx);
  const db = scopes.get(ctx.db);
  const transaction = scopes.get(tx);
  const same =
    db?.kind === 'tenant-db' &&
    transaction?.kind === 'tenant-tx' &&
    db.tenantId === ctx.tenant.id &&
    transaction.tenantId === ctx.tenant.id;
  if (!same) throw new Error('context と transaction のテナントが一致しません');
}

/** 共通 DB の transaction であることを確かめる */
export function assertControlTx(tx: ControlTx): void {
  if (scopes.get(tx)?.kind !== 'control-tx') {
    throw new Error('共通 DB の transaction ではありません');
  }
}
