import type { NodePgDatabase } from 'drizzle-orm/node-postgres';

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
  | 'execute'
  | '$with'
  | 'with'
  | '$count'
>;

interface Scoped<Kind extends string> {
  readonly [scopeBrand]: Kind;
}

/** transaction の開始。入れ子にはできない(tx には transaction がない) */
interface Transactional<Tx> {
  transaction<T>(run: (tx: Tx) => Promise<T>): Promise<T>;
}

export interface TenantTx extends Queries, Scoped<'tenant-tx'> {}
export interface TenantDb extends Queries, Transactional<TenantTx>, Scoped<'tenant-db'> {}

export interface ControlTx extends Queries, Scoped<'control-tx'> {}
export interface ControlDb extends Queries, Transactional<ControlTx>, Scoped<'control-db'> {}
