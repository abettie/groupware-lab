// 機能が使うもの。接続の内部は internal.ts(platform だけ)、共通 DB は control.ts
export {
  bytea,
  createdAt,
  deletedAt,
  idColumn,
  instant,
  randomIdColumn,
  updatedAt,
  version,
} from './columns.ts';
export { assertContext } from './context-registry.ts';
export { DbConnectTimeoutError } from './connect-timeout.ts';
export { assertSameTenant } from './scoped-db.ts';
export type { TenantDb, TenantTx } from './scoped-types.ts';
export { containsText } from './search.ts';
export { tenantTable } from './tables.ts';
