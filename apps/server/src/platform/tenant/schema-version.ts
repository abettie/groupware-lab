import { loadAppMigrations } from '../db/internal.ts';

/** API と worker の entry が、createTenantConnections の requiredSchemaVersion に渡す値 */
export function loadTenantSchemaVersion(appDirectory: string): number {
  return loadAppMigrations(appDirectory, 'tenant').latest;
}
