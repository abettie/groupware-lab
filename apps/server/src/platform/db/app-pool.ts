import pg from 'pg';
import type { DbServer } from '../config/index.ts';
import { DbConnectTimeoutError, isConnectTimeout } from './connect-timeout.ts';
import { APP_LIMITS, clientConfig } from './server.ts';

export interface AppPoolOptions {
  server: DbServer;
  user: string;
  database: string;
  /** 秘密情報の保管先から読む。結果は、認証に失敗するまで memory に保持する */
  password: () => Promise<string>;
  max: number;
  /** 新しい接続を使う前の確認。失敗した接続は捨てられる */
  verify?: (client: pg.ClientBase) => Promise<void>;
  /** テストが短い時間を渡す */
  limits?: Partial<typeof APP_LIMITS>;
}

export interface AppPool {
  connect(): Promise<pg.PoolClient>;
  end(): Promise<void>;
}

const INVALID_PASSWORD = '28P01';

/** アプリ用の user の pool */
export function createAppPool(options: AppPoolOptions): AppPool {
  const { server, user, database, max, verify, limits } = options;
  let cached: string | undefined;
  const password = async () => (cached ??= await options.password());
  const config = {
    ...clientConfig(server, { user, database, password }),
    ...APP_LIMITS,
    ...limits,
    max,
    idleTimeoutMillis: 30_000,
    maxLifetimeSeconds: 600,
  };
  // pg-pool は onConnect の Promise を待つが、@types/pg の型は void なので型を通さずに渡す
  const pool = new pg.Pool(Object.assign(config, verify && { onConnect: verify }));
  // 使っていない接続の切断。pool が捨てるので、process を落とさないことだけが目的
  pool.on('error', () => {});

  let ended: Promise<void> | undefined;
  async function connect() {
    try {
      return await pool.connect();
    } catch (error) {
      if (!(error instanceof pg.DatabaseError) || error.code !== INVALID_PASSWORD) throw error;
      // password が変わっていたら、読み直して 1 回だけやり直す
      cached = undefined;
      return await pool.connect();
    }
  }
  return {
    async connect() {
      try {
        return await connect();
      } catch (error) {
        throw isConnectTimeout(error) ? new DbConnectTimeoutError(error) : error;
      }
    },
    end: () => (ended ??= pool.end()),
  };
}
