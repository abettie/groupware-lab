import { systemClock } from '../platform/clock/index.ts';
import { loadConfigFromProcess } from '../platform/config/index.ts';
import {
  createApp,
  describeError,
  startServer,
  type Authenticator,
} from '../platform/http/index.ts';
import { waitForStopSignal } from './lifecycle.ts';
import { apiRoutes } from './routes.ts';

// ログインの実装(T-10)までは、誰も認証しない
const authenticator: Authenticator = {
  authenticateUser: () => Promise.resolve(undefined),
  authenticateSystem: () => Promise.resolve(undefined),
};

const config = loadConfigFromProcess();
const stopped = waitForStopSignal();
const app = createApp({
  routes: apiRoutes,
  authenticator,
  clock: systemClock,
  onError: (error, info) => {
    console.error(JSON.stringify({ ...info, ...describeError(error) }));
  },
  webDistDir: config.webDistDir,
});
const server = await startServer({ app, host: config.host, port: config.port, tls: config.tls });
const scheme = config.tls ? 'https' : 'http';
console.log(`API を起動しました: ${scheme}://${config.host}:${String(server.port)}`);

console.log(`${await stopped} を受け取ったので停止します`);
const { forced } = await server.close();
if (forced) {
  console.error('時間内に終わらない request があったので、打ち切りました');
  process.exit(1);
}
console.log('API を停止しました');
