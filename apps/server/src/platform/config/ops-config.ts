import { z } from 'zod';
import { loadConnectionConfig, readTextFile, type ConnectionConfig } from './connection-config.ts';
import { parseEnv, type Env } from './parse-env.ts';

export type { DbServer } from './connection-config.ts';

export interface OpsConfig extends ConnectionConfig {
  /** RDS の master user。最初の設定(bootstrap)だけが使う */
  master?: { user: string; password: string };
}

const EnvSchema = z.object({
  PGUSER: z.string().optional(),
  PGPASSWORD: z.string().optional(),
});

export function loadOpsConfig(
  env: Env,
  readFile: (path: string) => string = readTextFile,
): OpsConfig {
  const connection = loadConnectionConfig(env, readFile);
  const { PGUSER: user, PGPASSWORD: password } = parseEnv(EnvSchema, env);
  return { ...connection, ...(user && password ? { master: { user, password } } : {}) };
}

export function loadOpsConfigFromProcess(): OpsConfig {
  return loadOpsConfig(process.env);
}
