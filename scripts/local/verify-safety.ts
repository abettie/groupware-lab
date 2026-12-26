import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { endpointOf, type SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { terraformEnv, type Env } from './env.ts';
import { capture } from './run.ts';
import type { Check } from './check.ts';

/** 手元の設定が混ざった状況を作る。値はすべて偽物 */
function hostileEnv(directory: string): Env {
  const config = join(directory, 'config');
  const credentials = join(directory, 'credentials');
  writeFileSync(config, '[default]\nregion = us-east-1\n');
  writeFileSync(credentials, '[default]\naws_access_key_id = fake\naws_secret_access_key = fake\n');
  return {
    AWS_ACCESS_KEY_ID: 'fake',
    AWS_SECRET_ACCESS_KEY: 'fake',
    AWS_CONFIG_FILE: config,
    AWS_SHARED_CREDENTIALS_FILE: credentials,
    AWS_SESSION_TOKEN: 'fake',
    HTTPS_PROXY: 'http://127.0.0.1:2',
    https_proxy: 'http://127.0.0.1:2',
    NO_PROXY: '*',
    no_proxy: '*',
  };
}

/** providers.tf に sqs の data source を足した、一時的な構成を作る */
function prepareConfig(context: Context, config: SlotConfig, temporary: string) {
  const directory = join(temporary, 'terraform');
  mkdirSync(directory);
  for (const name of ['providers.tf', 'variables.tf', '.terraform.lock.hcl']) {
    copyFileSync(join(context.paths.tfDir, name), join(directory, name));
  }
  writeFileSync(
    join(directory, 'main.tf'),
    `terraform {
  required_providers {
    aws = { source = "hashicorp/aws" }
  }
}

data "aws_sqs_queues" "this" {}
`,
  );
  // 失敗を待つ時間を短くするため、再試行を減らす
  writeFileSync(join(directory, 'retry_override.tf'), 'provider "aws" {\n  max_retries = 1\n}\n');
  const endpoint = endpointOf(config);
  const env = terraformEnv(process.env, context.paths.home, endpoint, { registry: true });
  // AWS_ENDPOINT_URL があると全 service が Floci に向くので、外して確かめる
  delete env['AWS_ENDPOINT_URL'];
  return (args: string[], override: Env = {}) =>
    capture('terraform', args, {
      cwd: directory,
      env: { ...env, ...override },
      timeoutMs: 180_000,
    });
}

export async function verifySafety(
  context: Context,
  config: SlotConfig,
  temporary: string,
  check: Check,
): Promise<void> {
  const run = prepareConfig(context, config, temporary);
  const plan = (extra: Env = {}) =>
    run(['plan', '-input=false', '-no-color'], { ...hostileEnv(temporary), ...extra });
  await check('endpoints にない service への通信は、手元の設定があっても外に出ない', async () => {
    if ((await run(['init', '-input=false'])).code !== 0) return false;
    const result = await plan();
    return result.code !== 0 && /proxyconnect[\s\S]*127\.0\.0\.1:1:/.test(result.stderr);
  });
  await check('手元の AWS_PROFILE があると、通信の前に止まる', async () => {
    const result = await plan({ AWS_PROFILE: 'gwlab-verify-fake' });
    return result.code !== 0 && /failed to get shared config profile/.test(result.stderr);
  });
}
