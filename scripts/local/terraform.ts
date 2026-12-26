import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { overridesTerraform } from './args.ts';
import { endpointOf, type SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { terraformEnv } from './env.ts';
import { inherit, mustCapture } from './run.ts';

const TIMEOUT_MS = 600_000;

export interface TerraformOutputs {
  files_bucket: string;
  db_port: number;
  db_master_user_secret_arn: string;
  db_engine_version: string;
}

function needsInit({ paths }: Context): boolean {
  if (!existsSync(join(paths.tfDir, '.terraform')) || !existsSync(paths.initMarker)) return true;
  const initialized = statSync(paths.initMarker).mtimeMs;
  return ['versions.tf', 'main.tf', '.terraform.lock.hcl'].some(
    (name) => statSync(join(paths.tfDir, name)).mtimeMs > initialized,
  );
}

function assertNoOverrides({ paths }: Context): void {
  const found = readdirSync(paths.tfDir).filter(overridesTerraform);
  if (found.length > 0) {
    throw new Error(
      `接続先を上書きできる file があるので中断します: ${found.join(', ')}(${paths.tfDir})`,
    );
  }
}

export function runTerraform(
  context: Context,
  config: SlotConfig,
  args: string[],
  { timeoutMs }: { timeoutMs?: number } = {},
): Promise<number> {
  assertNoOverrides(context);
  const registry = ['init', 'providers'].includes(args.find((a) => !a.startsWith('-')) ?? '');
  return inherit('terraform', args, {
    cwd: context.paths.tfDir,
    env: terraformEnv(process.env, context.paths.home, endpointOf(config), { registry }),
    timeoutMs,
  });
}

export async function applyTerraform(context: Context, config: SlotConfig): Promise<void> {
  const run = async (args: string[]) => {
    const code = await runTerraform(context, config, args, { timeoutMs: TIMEOUT_MS });
    if (code !== 0) throw new Error(`terraform ${args[0] ?? ''} が失敗しました`);
  };
  if (needsInit(context)) {
    await run(['init', '-input=false']);
    writeFileSync(context.paths.initMarker, '');
  }
  await run(['apply', '-input=false', '-auto-approve']);
}

export async function terraformOutputs(
  context: Context,
  config: SlotConfig,
): Promise<TerraformOutputs> {
  assertNoOverrides(context);
  const stdout = await mustCapture('terraform', ['output', '-json'], {
    cwd: context.paths.tfDir,
    env: terraformEnv(process.env, context.paths.home, endpointOf(config)),
    timeoutMs: 60_000,
  });
  const outputs = JSON.parse(stdout) as Record<string, { value: unknown }>;
  return Object.fromEntries(
    Object.entries(outputs).map(([name, output]) => [name, output.value]),
  ) as unknown as TerraformOutputs;
}
