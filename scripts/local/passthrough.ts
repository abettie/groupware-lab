import { existsSync } from 'node:fs';
import { parseExecArgs, rejectedAwsArg, rejectedTerraformArg } from './args.ts';
import { endpointOf } from './config.ts';
import { prepareLocalDir, requireSlot, type Context } from './context.ts';
import { psqlSpec } from './db.ts';
import { runArgs, runName } from './docker.ts';
import { awsEnv, dockerEnv, execEnv } from './env.ts';
import { readEnvFile } from './envfile.ts';
import { guard } from './guard.ts';
import { inherit } from './run.ts';
import { runTerraform } from './terraform.ts';

async function guarded(context: Context) {
  const config = requireSlot(context);
  prepareLocalDir(context.paths);
  await guard(context, config);
  return config;
}

export async function terraform(context: Context, args: string[]): Promise<number> {
  const rejected = rejectedTerraformArg(args);
  if (rejected !== undefined) throw new Error(`${rejected} は指定できません`);
  return runTerraform(context, await guarded(context), args);
}

export async function aws(context: Context, args: string[]): Promise<number> {
  const rejected = rejectedAwsArg(args);
  if (rejected !== undefined) throw new Error(`${rejected} は指定できません`);
  const config = await guarded(context);
  const env = awsEnv(process.env, context.paths.home, endpointOf(config));
  return inherit('aws', args, { env, timeoutMs: 600_000 });
}

export async function psql(context: Context, args: string[]): Promise<number> {
  const config = await guarded(context);
  const spec = psqlSpec(context, config, args);
  const tty = process.stdin.isTTY && process.stdout.isTTY;
  // 利用者の SQL は副作用がありうるので、timeout も再試行もしない
  const flags = tty ? ['-i', '-t'] : ['-i'];
  return inherit('docker', runArgs(spec, runName(config.namespace), flags), {
    env: dockerEnv(process.env, spec.env),
  });
}

export async function exec(context: Context, args: string[]): Promise<number> {
  const { ops, command } = parseExecArgs(args);
  const [program = '', ...rest] = command;
  const config = await guarded(context);
  const { envFile, opsFile } = context.paths;
  if (!existsSync(envFile)) throw new Error('先に npm run local -- up を実行してください');
  const files = (ops ? [envFile, opsFile] : [envFile]).map(readEnvFile);
  if (files[0]?.['AWS_ENDPOINT_URL'] !== endpointOf(config)) {
    throw new Error('.env.local の接続先が古いので、npm run local -- up をやり直してください');
  }
  return inherit(program, rest, { env: execEnv(process.env, ...files) });
}
