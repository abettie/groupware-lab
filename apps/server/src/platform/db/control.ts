import type { DbServer } from '../config/index.ts';
import { createAppPool } from './app-pool.ts';
import { defaultClusterNames, type ClusterNames } from './names.ts';
import { createControlDb } from './scoped-db.ts';
import type { ControlDb } from './scoped-types.ts';

export { assertSystemContext } from './context-registry.ts';
export { assertControlTx } from './scoped-db.ts';
export type { ControlDb, ControlTx } from './scoped-types.ts';
export { controlTable } from './tables.ts';

export interface ControlDbOptions {
  server: DbServer;
  names?: ClusterNames;
  password: () => Promise<string>;
  max: number;
}

export function openControlDb(options: ControlDbOptions): {
  db: ControlDb;
  close(): Promise<void>;
} {
  const names = options.names ?? defaultClusterNames;
  const pool = createAppPool({
    server: options.server,
    user: names.controlAppUser,
    database: names.controlDatabase,
    password: options.password,
    max: options.max,
  });
  return { db: createControlDb(pool), close: () => pool.end() };
}
