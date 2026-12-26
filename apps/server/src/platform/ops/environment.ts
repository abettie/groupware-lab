import { join } from 'node:path';
import type { DbServer } from '../config/index.ts';
import {
  defaultClusterNames,
  loadAppMigrations,
  type ClusterNames,
  type Migrations,
  type Placement,
} from '../db/internal.ts';
import type { SecretStore } from '../secrets/index.ts';
import { loadTableClasses, type TableClasses } from './tables.ts';

/** ops の処理が使うもの */
export interface OpsEnvironment {
  server: DbServer;
  names: ClusterNames;
  secrets: SecretStore;
  migrations: Record<Placement, Migrations>;
  tables: Record<Placement, TableClasses>;
}

/** appDirectory は apps/server。migration と table の定義を読む */
export async function createOpsEnvironment(options: {
  server: DbServer;
  secrets: SecretStore;
  appDirectory: string;
  names?: ClusterNames;
}): Promise<OpsEnvironment> {
  const { server, secrets, appDirectory, names = defaultClusterNames } = options;
  const source = join(appDirectory, 'src');
  return {
    server,
    secrets,
    names,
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
