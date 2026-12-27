import { join } from 'node:path';
import type { DbServer } from '../config/index.ts';
import {
  defaultClusterNames,
  loadAppMigrations,
  type ClusterNames,
  type Migrations,
  type Placement,
} from '../db/internal.ts';
import { assertUniqueJobs, type JobDefinition } from '../jobs/index.ts';
import type { Logger } from '../log/index.ts';
import type { SecretStore } from '../secrets/index.ts';
import { loadTableClasses, type TableClasses } from './tables.ts';

/** ops の処理が使うもの */
export interface OpsEnvironment {
  server: DbServer;
  names: ClusterNames;
  secrets: SecretStore;
  migrations: Record<Placement, Migrations>;
  tables: Record<Placement, TableClasses>;
  /** queue と定期実行に反映する job の定義 */
  jobs: Record<Placement, readonly JobDefinition[]>;
  log: Logger;
}

/** appDirectory は apps/server。migration と table の定義を読む */
export async function createOpsEnvironment(options: {
  server: DbServer;
  secrets: SecretStore;
  appDirectory: string;
  jobs: OpsEnvironment['jobs'];
  log: Logger;
  names?: ClusterNames;
}): Promise<OpsEnvironment> {
  const { server, secrets, appDirectory, jobs, log, names = defaultClusterNames } = options;
  assertUniqueJobs([...jobs.tenant, ...jobs.control]);
  const source = join(appDirectory, 'src');
  return {
    server,
    secrets,
    names,
    jobs,
    log,
    migrations: {
      tenant: loadAppMigrations(appDirectory, 'tenant'),
      control: loadAppMigrations(appDirectory, 'control'),
    },
    tables: {
      tenant: await loadTableClasses(source, 'tenant'),
      control: await loadTableClasses(source, 'control'),
    },
  };
}
