// platform/tenant と platform/ops だけが使う
export { createAppPool, type AppPool } from './app-pool.ts';
export {
  assertContext,
  assertSystemContext,
  bindSystemAdmin,
  bindTenant,
  bindUser,
} from './context-registry.ts';
export {
  loadAppMigrations,
  loadMigrations,
  type Migration,
  type Migrations,
} from './migrations.ts';
export {
  defaultClusterNames,
  isTenantId,
  tenantAppUser,
  tenantDatabaseName,
  type ClusterNames,
} from './names.ts';
export { assertTenantDb, createControlDb, createTenantDb } from './scoped-db.ts';
export { APP_LIMITS, clientConfig } from './server.ts';
export { classificationOf, privileges, type Placement, type TableClass } from './tables.ts';
