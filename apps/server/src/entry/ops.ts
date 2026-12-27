import { fileURLToPath } from 'node:url';
import { loadOpsConfigFromProcess, type OpsConfig } from '../platform/config/index.ts';
import {
  bootstrap,
  createOpsEnvironment,
  createSystemAdmin,
  deadJobs,
  describeOpsError,
  disableSystemAdmin,
  inviteTenantAdmin,
  migrateAll,
  provisionPendingTenants,
  redriveJobs,
  resetSystemAdmin,
  seed,
  type Failure,
  type OpsEnvironment,
} from '../platform/ops/index.ts';
import { createLogger } from '../platform/log/index.ts';
import { createSsmSecretStore } from '../platform/secrets/index.ts';
import { controlJobs, tenantJobs } from './jobs.ts';
import { logUncaughtExceptions, startDeadline } from './lifecycle.ts';

const PROVISION_TIMEOUT_MS = 10 * 60 * 1000;

const log = createLogger({ service: 'ops' });
logUncaughtExceptions(log);

function report(failed: Failure[]) {
  for (const { tenantId, error } of failed) {
    log.child({ tenantId }).error('ops_tenant_failed', error, { detail: describeOpsError(error) });
  }
  if (failed.length > 0) process.exitCode = 1;
}

type Command = (env: OpsEnvironment, config: OpsConfig, args: string[]) => Promise<void>;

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
      const { migrated, failed, pending, unrecorded } = await migrateAll(env);
      log.info('migrate_finished', { migrated: migrated.length, pending: pending.length });
      if (unrecorded) process.exitCode = 1;
      report(failed ? [failed] : []);
    },
  ],
  [
    'provision',
    async (env) => {
      // event で起動するので、止まらない task が残らないようにする
      const cancel = startDeadline(log, PROVISION_TIMEOUT_MS);
      try {
        const { busy, provisioned, failed } = await provisionPendingTenants(env);
        if (busy) {
          log.info('provision_skipped', { reason: 'already_running' });
          return;
        }
        for (const tenantId of provisioned) log.child({ tenantId }).info('tenant_provisioned');
        log.info('provision_finished', { provisioned: provisioned.length });
        report(failed);
      } finally {
        cancel();
      }
    },
  ],
  [
    'jobs',
    async (env) => {
      for (const { target, jobs } of await deadJobs(env)) {
        // 一覧は DB ごとに新しい順の 100 件まで
        log.info('dead_jobs', { target, listed: jobs.length });
        for (const job of jobs) log.info('dead_job', { target, ...job });
      }
    },
  ],
  [
    'redrive-jobs',
    async (env, _config, [target, jobName]) => {
      if (target === undefined) {
        throw new Error('使い方: redrive-jobs <テナント ID | control> [job 名]');
      }
      const { count, unrecorded } = await redriveJobs(env, target, jobName);
      log.info('jobs_redriven', { target, count });
      if (unrecorded) process.exitCode = 1;
    },
  ],
  [
    'seed',
    async (env, config) => {
      const users = await seed(env, config.aws.target);
      log.info('seed_finished', { users: users.length });
      // パスワードは log に残さず、この表で 1 回だけ表示する
      const rows = users.map((u) => [u.tenantCode, u.loginId, u.password]);
      const table = [['テナント', 'ログイン ID', 'パスワード'], ...rows];
      process.stdout.write(`${table.map((row) => row.join('\t')).join('\n')}\n`);
    },
  ],
  // ログイン ID とメールアドレスは、log に出さない
  [
    'tenant-admin-invite',
    async (env, _config, [code, loginId, email]) => {
      if (code === undefined || loginId === undefined) {
        throw new Error(
          '使い方: tenant-admin-invite <テナントコード> <ログイン ID> [新しいメールアドレス]',
        );
      }
      const { tenantId, userId } = await inviteTenantAdmin(env, { code, loginId, email });
      log.child({ tenantId }).info('tenant_admin_link_requested', { userId });
    },
  ],
  [
    'system-admin-create',
    async (env, _config, [loginId, email]) => {
      if (loginId === undefined || email === undefined) {
        throw new Error('使い方: system-admin-create <ログイン ID> <メールアドレス>');
      }
      const systemAdminId = await createSystemAdmin(env, { loginId, email });
      log.info('system_admin_created', { systemAdminId });
    },
  ],
  [
    'system-admin-reset',
    async (env, _config, [loginId]) => {
      if (loginId === undefined) throw new Error('使い方: system-admin-reset <ログイン ID>');
      const systemAdminId = await resetSystemAdmin(env, loginId);
      log.info('system_admin_link_requested', { systemAdminId });
    },
  ],
  [
    'system-admin-disable',
    async (env, _config, [loginId]) => {
      if (loginId === undefined) throw new Error('使い方: system-admin-disable <ログイン ID>');
      const { systemAdminId, changed } = await disableSystemAdmin(env, loginId);
      log.info('system_admin_disabled', { systemAdminId, changed });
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
        log,
        jobs: {
          tenant: tenantJobs.map(({ job }) => job),
          control: controlJobs.map(({ job }) => job),
        },
      }),
      config,
      process.argv.slice(3),
    );
  } catch (error) {
    log.error('ops_failed', error, {
      command: process.argv[2] ?? '',
      detail: describeOpsError(error),
    });
    process.exitCode = 1;
  }
}
