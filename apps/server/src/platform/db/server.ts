import type { ClientConfig } from 'pg';
import type { DbServer } from '../config/index.ts';

export interface Login {
  user: string;
  database: string;
  password: string | (() => Promise<string>);
}

/** アプリの接続の上限。重い処理がほかのテナントに及ばないようにする */
export const APP_LIMITS = {
  statement_timeout: 15_000,
  lock_timeout: 5_000,
  idle_in_transaction_session_timeout: 30_000,
  connectionTimeoutMillis: 5_000,
  // server が応答しないときに待ち続けない。statement_timeout より長くする
  query_timeout: 20_000,
  keepAlive: true,
} satisfies ClientConfig;

/** pg が PG* の環境変数で補わないように、接続先はすべて明示する */
export function clientConfig(server: DbServer, login: Login): ClientConfig {
  const { host, port, tls } = server;
  const { user, database, password } = login;
  if (!host || !port || !user || !database || !password) {
    throw new Error('DB の接続先の指定が足りません');
  }
  return {
    host,
    port,
    user,
    database,
    password,
    ssl: tls === 'disabled' ? false : { ca: tls.ca },
    options: '-c TimeZone=UTC',
  };
}
