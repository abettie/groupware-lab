import { endpointOf, type SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { awsEnv, type Env } from './env.ts';
import { capture, mustCapture } from './run.ts';

const TIMEOUT_MS = 60_000;

export function awsClient(context: Context, config: SlotConfig) {
  const env = awsEnv(process.env, context.paths.home, endpointOf(config));
  const options = (override: Env) => ({ env: { ...env, ...override }, timeoutMs: TIMEOUT_MS });
  return {
    /** 失敗したら例外にする */
    must: (args: string[], override: Env = {}) => mustCapture('aws', args, options(override)),
    /** 失敗も結果として調べる */
    try: (args: string[], override: Env = {}) => capture('aws', args, options(override)),
  };
}

export type AwsClient = ReturnType<typeof awsClient>;
