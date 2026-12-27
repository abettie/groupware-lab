import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import {
  createServer as createTcpServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { systemClock } from '../platform/clock/index.ts';
import type { Logger } from '../platform/log/index.ts';
import { startDeadline } from './lifecycle.ts';

// 実際の process を起動し、stdout の読み手が消えても終了することを確かめる

const HOST = '127.0.0.1';
const ORIGIN = 'http://127.0.0.1:5173';
const WAIT_MS = 5_000;
const TEST_TIMEOUT_MS = 30_000;

type Child = ChildProcessByStdio<Writable, Readable, Readable>;

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  // 後に作ったもの(child)から片付ける
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function within<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`時間内に終わりません: ${what}`));
    }, WAIT_MS);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function listen(server: Server): Promise<number> {
  server.listen(0, HOST);
  await within(once(server, 'listening'), 'listen');
  return (server.address() as AddressInfo).port;
}

function start(args: string[], env: Record<string, string> = {}) {
  const child: Child = spawn(process.execPath, args, {
    // 手元の環境変数は引き継がない
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise<number | string | null>((resolve) => {
    child.once('exit', (code, signal) => {
      resolve(code ?? signal);
    });
  });
  cleanups.push(async () => {
    child.kill('SIGKILL');
    await within(exited, 'SIGKILL');
  });
  let output = '';
  let errors = '';
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (output += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (errors += chunk));

  /** event の行が stdout に出るまで待つ */
  function logged(event: string): Promise<Record<string, unknown>> {
    const found = new Promise<Record<string, unknown>>((resolve) => {
      const check = () => {
        const line = output.split('\n').find((text) => text.includes(`"event":"${event}"`));
        if (line === undefined || !output.includes(`${line}\n`)) return;
        child.stdout.off('data', check);
        resolve(JSON.parse(line) as Record<string, unknown>);
      };
      child.stdout.on('data', check);
      check();
    });
    return within(found, `${event}(stderr: ${errors})`);
  }

  /** 読み手がいなくなる */
  async function closeStdout() {
    const closed = once(child.stdout, 'close');
    child.stdout.destroy();
    await within(closed, 'stdout の close');
  }

  return {
    child,
    logged,
    closeStdout,
    exit: () => within(exited, `終了(stderr: ${errors})`),
    isRunning: () => child.exitCode === null && child.signalCode === null,
    output: () => output,
  };
}

/** request を保留し、release すると再試行されない error を返す SSM */
async function fakeSsm() {
  let release: () => void = () => undefined;
  let entered: () => void = () => undefined;
  const received = new Promise<void>((resolve) => (entered = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const server = createHttpServer((request, response) => {
    request.resume();
    entered();
    void released.then(() => {
      response.writeHead(400, { 'content-type': 'application/x-amz-json-1.1' });
      response.end('{"__type":"AccessDeniedException"}');
    });
  });
  const port = await listen(server);
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    url: `http://${HOST}:${String(port)}`,
    received: () => within(received, 'SSM への request'),
    release: () => {
      release();
    },
  };
}

async function createCertificate() {
  const { stdout } = await promisify(execFile)(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1'],
      ...['-noenc', '-keyout', '-', '-out', '-', '-days', '1', '-subj', '/CN=localhost'],
      ...['-addext', 'subjectAltName=IP:127.0.0.1'],
    ],
    { timeout: WAIT_MS },
  );
  const block = (label: string) =>
    new RegExp(`-----BEGIN ${label}-----[^-]+-----END ${label}-----\n`).exec(stdout)?.[0] ?? '';
  const cert = block('CERTIFICATE');
  // 作った直後は、検証する側の時計の誤差で「有効期間の前」になることがある。開始の 1 秒後まで待つ
  const usableAt = Date.parse(new X509Certificate(cert).validFrom) + 1_000;
  const remaining = usableAt - systemClock().getTime();
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, remaining)));
  return { key: block('PRIVATE KEY'), cert };
}

/**
 * password を求めるところまでの PostgreSQL。
 * pg は、server に求められてから password(SSM)を読む
 */
async function fakeDb() {
  const { key, cert } = await createCertificate();
  const sockets: Socket[] = [];
  const server = createTcpServer((socket) => {
    socket.on('error', () => undefined);
    sockets.push(socket);
    // SSLRequest に応じてから、TLS にする
    socket.once('data', () => {
      socket.write('S');
      const secure = new TLSSocket(socket, { isServer: true, key, cert });
      secure.on('error', () => undefined);
      // startup の message に、AuthenticationCleartextPassword を返す
      secure.once('data', () => secure.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3])));
    });
  });
  const port = await listen(server);
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return { port, ca: cert };
}

async function startEntry(name: 'api' | 'worker', env: Record<string, string> = {}) {
  const ssm = await fakeSsm();
  const db = await fakeDb();
  const entry = start([fileURLToPath(new URL(`${name}.ts`, import.meta.url))], {
    AWS_ENDPOINT_URL: ssm.url,
    AWS_REGION: 'ap-northeast-1',
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test',
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_CONFIG_FILE: '/dev/null',
    AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
    DB_HOST: HOST,
    DB_PORT: String(db.port),
    DB_CA: db.ca,
    MAIL_FROM: 'noreply@example.com',
    APP_ORIGIN: ORIGIN,
    FILES_BUCKET: 'gwlab-files',
    S3_PUBLIC_ENDPOINT_URL: ssm.url,
    ...env,
  });
  return { ...entry, ssm };
}

async function freePort(): Promise<number> {
  const server = createTcpServer();
  const port = await listen(server);
  server.close();
  return port;
}

/** 応答の status */
function login(port: number): Promise<number | undefined> {
  const body = JSON.stringify({ tenantCode: 'example', loginId: 'someone', password: 'dummy' });
  return new Promise((resolve, reject) => {
    const options = {
      host: HOST,
      port,
      path: '/api/auth/login',
      method: 'POST',
      agent: false as const,
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
    };
    httpRequest(options, (response) => {
      response.resume().once('end', () => {
        resolve(response.statusCode);
      });
    })
      .on('error', reject)
      .end(body);
  });
}

/** lifecycle.ts と logger だけを使う process */
function startScript(body: string) {
  const url = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
  return start([
    '--input-type=module',
    '-e',
    `import { createLogger } from ${url('../platform/log/index.ts')};
     import * as lifecycle from ${url('lifecycle.ts')};
     const log = createLogger({ service: 'test' });
     const writeLines = () => { for (const n of [1, 2, 3]) log.info('line', { n }); };
     ${body}`,
  ]);
}

describe('stdout の読み手がいない場合の終了', () => {
  it(
    'worker は、停止の途中で読み手が消えても code 0 で終わる',
    async () => {
      const worker = await startEntry('worker');
      await worker.ssm.received();
      worker.child.kill('SIGTERM');
      await worker.logged('worker_stopping');

      await worker.closeStdout();
      worker.ssm.release();

      expect(await worker.exit()).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'API は、進行中の request に応答してから code 0 で終わる',
    async () => {
      const port = await freePort();
      const api = await startEntry('api', { HOST, PORT: String(port), API_TLS: 'off' });
      expect(await api.logged('api_started')).toMatchObject({ port });
      const status = login(port);
      await api.ssm.received();
      api.child.kill('SIGTERM');
      await api.logged('api_stopping');

      await api.closeStdout();
      expect(api.isRunning()).toBe(true);
      api.ssm.release();

      expect(await within(status, '応答')).toBeGreaterThanOrEqual(500);
      // pg は password を読めなかった接続を閉じない。偽の DB も切らないまま、終了を待つ
      expect(await api.exit()).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    '捕まえていない例外は、読み手がいなくても code 1 で終わる',
    async () => {
      const script = startScript(`
        lifecycle.logUncaughtExceptions(log);
        process.stdin.once('data', () => {
          writeLines();
          throw new Error('test');
        });
        log.info('ready');`);
      await script.logged('ready');

      await script.closeStdout();
      script.child.stdin.end('go');

      expect(await script.exit()).toBe(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    '例外の後に正常の終了を指示しても、code 1 を保つ',
    async () => {
      // 後から登録した listener は、log の handler のすぐ後に呼ばれる
      const script = startScript(`
        lifecycle.logUncaughtExceptions(log);
        process.on('uncaughtException', () => lifecycle.exitAfterLog(0));
        throw new Error('test');`);

      expect(await script.exit()).toBe(1);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'exitAfterLog は、直前の log を欠かさず、終了 code を保つ',
    async () => {
      // 動き続けるものがあっても終了する
      const script = startScript(`
        setInterval(() => undefined, 60_000);
        writeLines();
        lifecycle.exitAfterLog(3);`);
      const closed = once(script.child, 'close');

      expect(await script.exit()).toBe(3);
      await within(closed, 'close');
      expect(script.output().match(/"n":\d/g)).toEqual(['"n":1', '"n":2', '"n":3']);
    },
    TEST_TIMEOUT_MS,
  );
});

describe('startDeadline', () => {
  const start = () => {
    vi.useFakeTimers();
    cleanups.push(() => vi.useRealTimers());
    const log = { error: vi.fn() };
    const exit = vi.fn();
    const cancel = startDeadline(log as unknown as Logger, 1_000, exit);
    return { log, exit, cancel };
  };

  it('時間を超えたら log を残して失敗で終了する', () => {
    const { log, exit } = start();

    vi.advanceTimersByTime(999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(exit).toHaveBeenCalledWith(1);
    expect(log.error).toHaveBeenCalledWith('ops_timeout', expect.any(Error), { timeoutMs: 1_000 });
  });

  it('取り消したら何もしない', () => {
    const { log, exit, cancel } = start();

    cancel();
    vi.advanceTimersByTime(2_000);

    expect(exit).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });
});
