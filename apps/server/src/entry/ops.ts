import { fileURLToPath } from 'node:url';
import { loadOpsConfigFromProcess, type OpsConfig } from '../platform/config/index.ts';
import {
  bootstrap,
  createOpsEnvironment,
  describeOpsError,
  migrateAll,
  provisionPendingTenants,
  provisionTenant,
  registerTenant,
  type Failure,
  type OpsEnvironment,
} from '../platform/ops/index.ts';
import { createLogger } from '../platform/log/index.ts';
import { createSsmSecretStore } from '../platform/secrets/index.ts';
import { logUncaughtExceptions } from './lifecycle.ts';

const log = createLogger({ service: 'ops' });
logUncaughtExceptions(log);

const SEED_TENANTS = [
  { code: 'alpha', name: 'Alpha' },
  { code: 'beta', name: 'Beta' },
];

function report(failed: Failure[]) {
  for (const { tenantId, error } of failed) {
    log.child({ tenantId }).error('ops_tenant_failed', error, { detail: describeOpsError(error) });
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
      log.info('bootstrap_completed');
    },
  ],
  [
    'migrate',
    async (env) => {
      const { migrated, failed, pending } = await migrateAll(env);
      log.info('migrate_finished', { migrated: migrated.length, pending: pending.length });
      report(failed ? [failed] : []);
    },
  ],
  [
    'provision',
    async (env) => {
      const { provisioned, failed } = await provisionPendingTenants(env);
      for (const tenantId of provisioned) log.child({ tenantId }).info('tenant_provisioned');
      log.info('provision_finished', { provisioned: provisioned.length });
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
        log.child({ tenantId }).info('tenant_seeded', { result });
      }
    },
  ],
]);

const command = commands.get(process.argv[2] ?? '');
if (!command) {
  process.stderr.write(`使い方: npm run ops -- <${[...commands.keys()].join(' | ')}>\n`);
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
    log.error('ops_failed', error, {
      command: process.argv[2] ?? '',
      detail: describeOpsError(error),
    });
    process.exitCode = 1;
  }
}
