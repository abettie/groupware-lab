import { systemClock } from '../platform/clock/index.ts';
import { loadConfigFromProcess } from '../platform/config/index.ts';
import { createApp, startServer, type Authenticator } from '../platform/http/index.ts';
import { createLogger } from '../platform/log/index.ts';
import { logUncaughtExceptions, waitForStopSignal } from './lifecycle.ts';
import { apiRoutes } from './routes.ts';

// ログインの実装(T-10)までは、誰も認証しない
const authenticator: Authenticator = {
  authenticateUser: () => Promise.resolve(undefined),
  authenticateSystem: () => Promise.resolve(undefined),
};

// 設定の誤りは message を読む必要があるので、log の handler を入れる前に読む
const config = loadConfigFromProcess();
const log = createLogger({ service: 'api' });
logUncaughtExceptions(log);
const stopped = waitForStopSignal();
const app = createApp({
  routes: apiRoutes,
  authenticator,
  clock: systemClock,
  log,
  webDistDir: config.webDistDir,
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
  process.exit(1);
}
log.info('api_stopped');
