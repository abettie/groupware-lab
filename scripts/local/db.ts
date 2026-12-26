import { setTimeout as sleep } from 'node:timers/promises';
import { composeImages, flociContainer, type SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { runContainer, type RunSpec } from './docker.ts';
import type { Env } from './env.ts';
import { readEnvFile } from './envfile.ts';

/** psql を、固定した image のコンテナで Floci の network から実行するための指定 */
export function psqlSpec(
  context: Context,
  config: SlotConfig,
  args: string[],
  override: Env = {},
): RunSpec {
  const ops = readEnvFile(context.paths.opsFile);
  const app = readEnvFile(context.paths.envFile);
  return {
    namespace: config.namespace,
    image: composeImages(context.paths.compose).postgres,
    volumes: [`${context.paths.ca}:/ca.pem:ro`],
    env: {
      PGHOST: flociContainer(config),
      PGPORT: app['DB_PORT'] ?? '',
      PGDATABASE: 'postgres',
      PGUSER: ops['PGUSER'] ?? '',
      PGPASSWORD: ops['PGPASSWORD'] ?? '',
      PGSSLMODE: 'verify-full',
      PGSSLROOTCERT: '/ca.pem',
      PGCONNECT_TIMEOUT: '5',
      ...override,
    },
    command: ['psql', ...args],
  };
}

export function query(context: Context, config: SlotConfig, sql: string, override: Env = {}) {
  return runContainer(psqlSpec(context, config, ['-X', '-A', '-t', '-c', sql], override));
}

export async function waitForDatabase(context: Context, config: SlotConfig): Promise<void> {
  const deadline = performance.now() + 120_000;
  for (;;) {
    const result = await query(context, config, 'select 1');
    if (result.code === 0) return;
    if (performance.now() > deadline) {
      throw new Error(`DB に接続できません: ${result.stderr.trim()}`);
    }
    await sleep(2_000);
  }
}
