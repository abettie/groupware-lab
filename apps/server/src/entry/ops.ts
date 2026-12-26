import { fileURLToPath } from 'node:url';
import { loadOpsConfigFromProcess, type OpsConfig } from '../platform/config/index.ts';
import {
  bootstrap,
  createOpsEnvironment,
  describeError,
  migrateAll,
  provisionPendingTenants,
  provisionTenant,
  registerTenant,
  type Failure,
  type OpsEnvironment,
} from '../platform/ops/index.ts';
import { createSsmSecretStore } from '../platform/secrets/index.ts';

const SEED_TENANTS = [
  { code: 'alpha', name: 'Alpha' },
  { code: 'beta', name: 'Beta' },
];

function report(failed: Failure[]) {
  for (const { tenantId, error } of failed) {
    console.error(`失敗: ${tenantId} ${describeError(error)}`);
  }
  if (failed.length > 0) process.exitCode = 1;
}

type Command = (env: OpsEnvironment, config: OpsConfig) => Promise<void>;

const commands = new Map<string, Command>([
  [
    'bootstrap',
    async (env, config) => {
      if (!config.master) throw new Error('bootstrap には PGUSER と PGPASSWORD が必要です');
      await bootstrap(env, config.master);
      console.log('bootstrap が完了しました');
    },
  ],
  [
    'migrate',
    async (env) => {
      const { migrated, failed, pending } = await migrateAll(env);
      console.log(
        `migrate: テナント ${String(migrated.length)} 件が完了、未実行 ${String(pending.length)} 件`,
      );
      report(failed ? [failed] : []);
    },
  ],
  [
    'provision',
    async (env) => {
      const { provisioned, failed } = await provisionPendingTenants(env);
      for (const tenantId of provisioned) console.log(`作成: ${tenantId}`);
      console.log(`provision: ${String(provisioned.length)} 件を作成しました`);
      report(failed);
    },
  ],
  [
    'seed',
    async (env, config) => {
      if (config.aws.target !== 'local') throw new Error('seed は local だけで使えます');
      for (const tenant of SEED_TENANTS) {
        const tenantId = await registerTenant(env, tenant);
        const result = await provisionTenant(env, tenantId);
        console.log(`${result === 'provisioned' ? '作成' : '作成済み'}: ${tenantId}`);
      }
    },
  ],
]);

const command = commands.get(process.argv[2] ?? '');
if (!command) {
  console.error(`使い方: npm run ops -- <${[...commands.keys()].join(' | ')}>`);
  process.exitCode = 1;
} else {
  try {
    // command の指定がなければ、設定は読まない(image の検査は設定なしで起動する)
    const config = loadOpsConfigFromProcess();
    await command(
      await createOpsEnvironment({
        server: config.db,
        secrets: createSsmSecretStore(config.aws),
        appDirectory: fileURLToPath(new URL('../..', import.meta.url)),
      }),
      config,
    );
  } catch (error) {
    console.error(`失敗: ${describeError(error)}`);
    process.exitCode = 1;
  }
}
