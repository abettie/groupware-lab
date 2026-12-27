import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { systemClock } from '../platform/clock/index.ts';
import { loadWorkerConfigFromProcess } from '../platform/config/index.ts';
import { openControlDb } from '../platform/db/control.ts';
import { createEventBridgeSender } from '../platform/events/index.ts';
import { startJobWorker } from '../platform/jobs/index.ts';
import { createLogger } from '../platform/log/index.ts';
import { createSesMailer } from '../platform/mail/index.ts';
import { createS3ObjectStore } from '../platform/object-store/index.ts';
import { controlPasswordName, createSsmSecretStore } from '../platform/secrets/index.ts';
import { createTenantConnections, loadTenantSchemaVersion } from '../platform/tenant/index.ts';
import { controlJobs, tenantJobs } from './jobs.ts';
import { exitAfterLog, logUncaughtExceptions, waitForStopSignal } from './lifecycle.ts';

// 設定の誤りは message を読む必要があるので、log の handler を入れる前に読む
const config = loadWorkerConfigFromProcess();
const log = createLogger({ service: 'worker' });
logUncaughtExceptions(log);
const stopped = waitForStopSignal();

const secrets = createSsmSecretStore(config.aws);
const control = openControlDb({
  server: config.db,
  max: config.dbControlPoolMax,
  password: async () => {
    const password = await secrets.get(controlPasswordName);
    if (password === undefined) throw new Error('共通 DB の password がありません');
    return password;
  },
});
const connections = createTenantConnections({
  control: control.db,
  server: config.db,
  secrets,
  objectStore: createS3ObjectStore({
    region: config.aws.region,
    endpoint: config.aws.endpoint,
    bucket: config.files.bucket,
  }),
  poolMax: config.dbTenantPoolMax,
  requiredSchemaVersion: loadTenantSchemaVersion(fileURLToPath(new URL('../..', import.meta.url))),
});
const worker = startJobWorker({
  connections,
  control: control.db,
  clock: systemClock,
  log,
  mailer: createSesMailer({
    region: config.aws.region,
    endpoint: config.aws.endpoint,
    from: config.mail.from,
    appOrigin: config.appOrigin,
  }),
  events: createEventBridgeSender({ region: config.aws.region, endpoint: config.aws.endpoint }),
  tenantJobs,
  controlJobs,
});
log.info('worker_started');

log.info('worker_stopping', { signal: await stopped });
// DB に届かなくても、打ち切った handler が接続を持ち続けていても、終了する(合わせて 28 秒以内)
await Promise.race([worker.stop(), sleep(23_000)]);
await Promise.race([Promise.all([connections.close(), control.close()]), sleep(5_000)]);
log.info('worker_stopped');
exitAfterLog(0);
