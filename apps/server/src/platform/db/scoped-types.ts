import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { PgRaw } from 'drizzle-orm/pg-core/query-builders/raw';
import type { QueryResult } from 'pg';

declare const scopeBrand: unique symbol;

/** drizzle のうち、問い合わせだけを公開する。pool や session は、接続の検査を迂回できるので渡さない */
type Queries = Pick<
  NodePgDatabase,
  | 'select'
  | 'selectDistinct'
  | 'selectDistinctOn'
  | 'insert'
  | 'update'
  | 'delete'
  | '$with'
  | 'with'
  | '$count'
>;

/** 文字列は受け取らない。値を埋め込んだ SQL をそのまま実行できないようにする */
interface Execute {
  execute<TRow extends Record<string, unknown> = Record<string, unknown>>(
    query: SQL,
  ): PgRaw<QueryResult<TRow>>;
}

interface Scoped<Kind extends string> {
  readonly [scopeBrand]: Kind;
}

/** transaction の開始。入れ子にはできない(tx には transaction がない) */
interface Transactional<Tx> {
  transaction<T>(run: (tx: Tx) => Promise<T>): Promise<T>;
}

export interface TenantTx extends Queries, Execute, Scoped<'tenant-tx'> {}
export interface TenantDb extends Queries, Execute, Transactional<TenantTx>, Scoped<'tenant-db'> {}

export interface ControlTx extends Queries, Execute, Scoped<'control-tx'> {}
export interface ControlDb
  extends Queries, Execute, Transactional<ControlTx>, Scoped<'control-db'> {}
