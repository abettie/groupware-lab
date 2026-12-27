import { fileURLToPath } from 'node:url';
import { createAuth } from '../platform/auth/index.ts';
import { systemClock } from '../platform/clock/index.ts';
import { loadApiConfigFromProcess } from '../platform/config/index.ts';
import { openControlDb } from '../platform/db/control.ts';
import { createApp, startServer } from '../platform/http/index.ts';
import { createLogger } from '../platform/log/index.ts';
import { createS3ObjectStore } from '../platform/object-store/index.ts';
import { controlPasswordName, createSsmSecretStore } from '../platform/secrets/index.ts';
import { createTenantConnections, loadTenantSchemaVersion } from '../platform/tenant/index.ts';
import { exitAfterLog, logUncaughtExceptions, waitForStopSignal } from './lifecycle.ts';
import { apiRoutes } from './routes.ts';

// 設定の誤りは message を読む必要があるので、log の handler を入れる前に読む
const config = loadApiConfigFromProcess();
const log = createLogger({ service: 'api' });
logUncaughtExceptions(log);
const stopped = waitForStopSignal();

// DB と SSM には、最初に使うときに接続する。届かなくても起動する
const secrets = createSsmSecretStore(config.aws);
const controlPassword = async () => {
  const password = await secrets.get(controlPasswordName);
  if (password === undefined) throw new Error('共通 DB の password がありません');
  return password;
};
const openControl = (max: number) =>
  openControlDb({ server: config.db, password: controlPassword, max });
const control = openControl(config.dbControlPoolMax);
// ログインが混んでも、ログイン済みの request が接続を待たないように分ける
const loginControl = openControl(config.dbLoginPoolMax);
const objectStore = createS3ObjectStore({
  region: config.aws.region,
  endpoint: config.aws.endpoint,
  publicEndpoint: config.files.publicEndpoint,
  bucket: config.files.bucket,
});
const connections = createTenantConnections({
  control: control.db,
  server: config.db,
  secrets,
  objectStore,
  poolMax: config.dbTenantPoolMax,
  requiredSchemaVersion: loadTenantSchemaVersion(fileURLToPath(new URL('../..', import.meta.url))),
});

const app = createApp({
  routes: apiRoutes,
  authenticator: createAuth({ control: control.db, loginControl: loginControl.db, connections }),
  clock: systemClock,
  log,
  appOrigin: config.appOrigin,
  trustedProxyHops: config.trustedProxyHops,
  webDistDir: config.webDistDir,
  uploadOrigin: objectStore.uploadOrigin,
});
const server = await startServer({ app, host: config.host, port: config.port, tls: config.tls });
log.info('api_started', {
  scheme: config.tls ? 'https' : 'http',
  host: config.host,
  port: server.port,
});

log.info('api_stopping', { signal: await stopped });
const { forced } = await server.close();
if (forced) {
  // 時間内に終わらない request があったので、打ち切った
  log.warn('api_forced_close');
  exitAfterLog(1);
} else {
  await connections.close();
  await Promise.all([control.close(), loginControl.close()]);
  log.info('api_stopped');
  // DB に認証の途中の接続が残っていても、終了する
  exitAfterLog(0);
}
