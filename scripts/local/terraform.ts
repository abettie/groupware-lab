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
  mail_sender_address: string;
  /** app を起動していなければ null */
  app?: { cluster_name: string; service_name: string; target_group_arn: string } | null;
  worker?: { cluster_name: string; service_name: string } | null;
  ops?: { task_family: string; log_group_name: string } | null;
}

function needsInit({ paths }: Context): boolean {
  if (!existsSync(join(paths.tfDir, '.terraform')) || !existsSync(paths.initMarker)) return true;
  const initialized = statSync(paths.initMarker).mtimeMs;
  // module の追加は、どの .tf にも書ける
  return readdirSync(paths.tfDir)
    .filter((name) => name.endsWith('.tf') || name === '.terraform.lock.hcl')
    .some((name) => statSync(join(paths.tfDir, name)).mtimeMs > initialized);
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

/** slot で変わる値。up と app が同じ値を渡し、交互に実行しても差分が出ないようにする */
export const terraformVars = (config: SlotConfig): Record<string, string> => ({
  alb_http_port: String(config.albHttpPort),
  app_origin: `http://127.0.0.1:${String(config.webPort)}`,
});

export async function applyTerraform(
  context: Context,
  config: SlotConfig,
  vars: Record<string, string> = {},
): Promise<void> {
  const run = async (args: string[]) => {
    const code = await runTerraform(context, config, args, { timeoutMs: TIMEOUT_MS });
    if (code !== 0) throw new Error(`terraform ${args[0] ?? ''} が失敗しました`);
  };
  if (needsInit(context)) {
    await run(['init', '-input=false']);
    writeFileSync(context.paths.initMarker, '');
  }
  const options = Object.entries(vars).map(([name, value]) => `-var=${name}=${value}`);
  await run(['apply', '-input=false', '-auto-approve', ...options]);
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
