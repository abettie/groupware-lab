import { loadConfigFromProcess } from '../platform/config/index.ts';
import { createApp } from '../platform/http/app.ts';
import { startServer } from '../platform/http/server.ts';
import { waitForStopSignal } from './lifecycle.ts';

const config = loadConfigFromProcess();
const stopped = waitForStopSignal();
const app = createApp({ webDistDir: config.webDistDir });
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
