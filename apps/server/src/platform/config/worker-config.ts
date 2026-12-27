import { z } from 'zod';
import { loadConnectionConfig, type ConnectionConfig } from './connection-config.ts';
import { parseEnv, type Env } from './parse-env.ts';
import { bucketName, origin, poolMax } from './values.ts';

export interface WorkerConfig extends ConnectionConfig {
  mail: { from: string };
  /** メールに書く URL の origin */
  appOrigin: string;
  dbControlPoolMax: number;
  dbTenantPoolMax: number;
  files: { bucket: string };
}

const EnvSchema = z.object({
  MAIL_FROM: z.email().max(254),
  APP_ORIGIN: origin,
  DB_CONTROL_POOL_MAX: poolMax.default(2),
  DB_TENANT_POOL_MAX: poolMax.default(4),
  FILES_BUCKET: bucketName,
});

export function loadWorkerConfig(env: Env, readFile?: (path: string) => string): WorkerConfig {
  const connection = loadConnectionConfig(env, readFile);
  const data = parseEnv(EnvSchema, env);
  if (connection.aws.target === 'aws' && !data.APP_ORIGIN.startsWith('https:')) {
    throw new Error('AWS_TARGET=aws では、APP_ORIGIN は https にしてください');
  }
  return {
    ...connection,
    mail: { from: data.MAIL_FROM },
    appOrigin: data.APP_ORIGIN,
    dbControlPoolMax: data.DB_CONTROL_POOL_MAX,
    dbTenantPoolMax: data.DB_TENANT_POOL_MAX,
    files: { bucket: data.FILES_BUCKET },
  };
}

export function loadWorkerConfigFromProcess(): WorkerConfig {
  return loadWorkerConfig(process.env);
}
