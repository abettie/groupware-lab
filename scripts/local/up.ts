import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { awsClient } from './aws.ts';
import { composeImages, endpointOf, slotConfig, type SlotConfig } from './config.ts';
import { prepareLocalDir, type Context } from './context.ts';
import { waitForDatabase } from './db.ts';
import { dockerArgs, hasResources } from './docker.ts';
import { awsSettings, dockerEnv } from './env.ts';
import { writeEnvFile } from './envfile.ts';
import { fetchHealth, guard } from './guard.ts';
import { assertOwnContainers } from './owner.ts';
import { inherit } from './run.ts';
import { secretStrings } from './secret.ts';
import { claimSlot } from './slot.ts';
import {
  applyTerraform,
  terraformOutputs,
  terraformVars,
  type TerraformOutputs,
} from './terraform.ts';

export function composeEnv(config: SlotConfig) {
  return dockerEnv(process.env, {
    GW_NAMESPACE: config.namespace,
    GW_FLOCI_PORT: String(config.apiPort),
    GW_RDS_PORT_BASE: String(config.rdsPortBase),
    GW_RDS_PORT_MAX: String(config.rdsPortMax),
    GW_ALB_HTTP_PORT: String(config.albHttpPort),
    GW_ALB_HTTPS_PORT: String(config.albHttpsPort),
    GW_WEB_PORT: String(config.webPort),
    GW_APP_PORT: String(config.appPort),
  });
}

async function composeUp(context: Context, config: SlotConfig): Promise<void> {
  const { root, compose } = context.paths;
  // --env-file で、repo の .env を compose が読まないようにする
  const args = ['compose', '--env-file', '/dev/null', '--project-directory', root, '-f', compose];
  const code = await inherit('docker', dockerArgs([...args, 'up', '-d']), {
    env: composeEnv(config),
    timeoutMs: 600_000,
  });
  if (code !== 0) throw new Error('docker compose up が失敗しました');
}

async function waitForFloci(context: Context, config: SlotConfig): Promise<void> {
  const version = composeImages(context.paths.compose).flociVersion;
  const deadline = performance.now() + 60_000;
  while (performance.now() < deadline) {
    const health = await fetchHealth(endpointOf(config));
    if (health?.status === 200 && health.body.includes(version)) return;
    await sleep(500);
  }
  throw new Error('Floci が起動しません');
}

async function writeConnectionFiles(
  context: Context,
  config: SlotConfig,
  outputs: TerraformOutputs,
): Promise<void> {
  const { paths } = context;
  const endpoint = endpointOf(config);
  const ca = await fetch(`${endpoint}/_floci/ca.pem`, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!ca.ok) throw new Error('CA の証明書を取得できません');
  writeFileSync(paths.ca, await ca.text());

  const secretArn = outputs.db_master_user_secret_arn;
  const secret = await awsClient(context, config).must([
    ...['secretsmanager', 'get-secret-value', '--secret-id', secretArn],
    ...['--query', 'SecretString', '--output', 'text'],
  ]);
  const { username, password } = secretStrings(secret, ['username', 'password']);

  writeEnvFile(paths.envFile, {
    HOST: '127.0.0.1',
    PORT: String(config.appPort),
    WEB_PORT: String(config.webPort),
    ...awsSettings(endpoint),
    S3_PUBLIC_ENDPOINT_URL: endpoint,
    FILES_BUCKET: outputs.files_bucket,
    MAIL_FROM: outputs.mail_sender_address,
    // 開発では画面の server が API に中継するので、画面の origin になる。メールに書く URL にも使う
    APP_ORIGIN: `http://127.0.0.1:${String(config.webPort)}`,
    DB_HOST: '127.0.0.1',
    DB_PORT: String(outputs.db_port),
    DB_CA_FILE: paths.ca,
  });
  // migration や DB のテストがそのまま使えるように、libpq の変数名にする
  writeEnvFile(paths.opsFile, {
    PGHOST: '127.0.0.1',
    PGPORT: String(outputs.db_port),
    PGUSER: username,
    PGPASSWORD: password,
    PGDATABASE: 'postgres',
    PGSSLMODE: 'verify-full',
    PGSSLROOTCERT: paths.ca,
  });
}

export async function up(context: Context): Promise<void> {
  const store = { slotsDir: context.worktree.slotsDir, hasResources, log: console.log };
  const config = slotConfig(await claimSlot(store, context.worktree));
  prepareLocalDir(context.paths);
  console.log(`slot ${String(config.slot)} (${config.namespace}) を起動します`);
  await assertOwnContainers(config.namespace, context.worktree.root);
  await composeUp(context, config);
  await waitForFloci(context, config);
  await guard(context, config);
  await applyTerraform(context, config, terraformVars(config));
  await writeConnectionFiles(context, config, await terraformOutputs(context, config));
  await waitForDatabase(context, config);
  console.log(
    [
      '起動しました',
      `  Floci: ${endpointOf(config)}`,
      `  API の port: ${String(config.appPort)} / 画面の port: ${String(config.webPort)}`,
      '  接続情報: .env.local(master の認証情報は .env.local.ops)',
    ].join('\n'),
  );
}
