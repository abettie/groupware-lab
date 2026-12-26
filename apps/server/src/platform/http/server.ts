import { createServer as createHttpsServer } from 'node:https';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { createAdaptorServer } from '@hono/node-server';
import type { App } from './app.ts';
import { createSelfSignedCertificate } from './certificate.ts';

// ALB の idle timeout(60 秒)より長くする。短いと、ALB が再利用した接続を API が先に閉じて 502 になる
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
// ECS の stopTimeout(30 秒)より短くして、SIGKILL の前に終わる
const SHUTDOWN_TIMEOUT_MS = 25_000;
const IDLE_SWEEP_MS = 100;
// 少しずつ送って接続を占有する request を打ち切る
const HEADERS_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 30_000;
// 上の 2 つの期限切れを調べる間隔。既定の 30 秒では、打ち切りが遅れる
const TIMEOUT_CHECK_INTERVAL_MS = 5_000;
const MAX_CONNECTIONS = 1000;

export interface ServerOptions {
  app: Pick<App, 'fetch'>;
  host: string;
  port: number;
  tls: boolean;
  shutdownTimeoutMs?: number;
}

export interface RunningServer {
  port: number;
  /** 進行中の request を待って止める。forced は、上限を過ぎて打ち切ったこと */
  close: () => Promise<{ forced: boolean }>;
}

export async function createNodeServer({ app, tls }: ServerOptions): Promise<Server> {
  // connectionsCheckingInterval は、作成のときにだけ指定できる
  const serverOptions = {
    connectionsCheckingInterval: TIMEOUT_CHECK_INTERVAL_MS,
    ...(tls && (await createSelfSignedCertificate())),
  };
  const server = createAdaptorServer({
    fetch: app.fetch,
    createServer: tls ? createHttpsServer : createHttpServer,
    serverOptions,
  }) as Server;
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.maxConnections = MAX_CONNECTIONS;
  return server;
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function createCloser(server: Server, timeoutMs: number): RunningServer['close'] {
  let requests = 0;
  server.on('request', (_request, response) => {
    requests += 1;
    response.once('close', () => (requests -= 1));
  });
  // TLS の接続の確立中のものは closeAllConnections の対象外なので、自分でも持つ
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });

  return () =>
    new Promise((resolve) => {
      let forced = false;
      // 応答を終えて idle になった keep-alive の接続を、すぐに閉じる
      const sweep = setInterval(() => {
        server.closeIdleConnections();
      }, IDLE_SWEEP_MS);
      const deadline = setTimeout(() => {
        forced = requests > 0;
        server.closeAllConnections();
        for (const socket of sockets) socket.destroy();
      }, timeoutMs);
      server.close(() => {
        clearInterval(sweep);
        clearTimeout(deadline);
        resolve({ forced });
      });
    });
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const server = await createNodeServer(options);
  const close = createCloser(server, options.shutdownTimeoutMs ?? SHUTDOWN_TIMEOUT_MS);
  return { port: await listen(server, options.port, options.host), close };
}
