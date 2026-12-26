import { Agent, request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { connect } from 'node:net';
import { connect as connectTls, TLSSocket } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from './app.ts';
import { defineRoute } from './define-route.ts';
import { testOptions } from './test-options.ts';
import { createNodeServer, startServer, type RunningServer, type ServerOptions } from './server.ts';

const HOST = '127.0.0.1';
const started: RunningServer[] = [];
const agents: Agent[] = [];

afterEach(async () => {
  for (const agent of agents.splice(0)) agent.destroy();
  await Promise.all(started.splice(0).map((server) => server.close()));
});

async function start(options: Partial<ServerOptions> = {}): Promise<RunningServer> {
  const server = await startServer({
    app: createApp(testOptions),
    host: HOST,
    port: 0,
    tls: false,
    ...options,
  });
  let closing: ReturnType<RunningServer['close']> | undefined;
  // テストで閉じた後の afterEach でも、同じ結果を待つ
  const wrapped = { port: server.port, close: () => (closing ??= server.close()) };
  started.push(wrapped);
  return wrapped;
}

/** 呼ばれたことを知らせ、release するまで応答しない app */
function slowApp() {
  let release: () => void = () => undefined;
  let entered: () => void = () => undefined;
  const received = new Promise<void>((resolve) => (entered = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  const app = {
    fetch: async () => {
      entered();
      await released;
      return new Response('done');
    },
  };
  return {
    app,
    received,
    release: () => {
      release();
    },
  };
}

function keepAliveAgent(): Agent {
  const agent = new Agent({ keepAlive: true });
  agents.push(agent);
  return agent;
}

function get(port: number, agent: Agent | false = false): Promise<string> {
  return new Promise((resolve, reject) => {
    httpRequest({ host: HOST, port, path: '/api/health', agent }, (response) => {
      readBody(response).then(resolve, reject);
    })
      .on('error', reject)
      .end();
  });
}

async function readBody(response: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of response.setEncoding('utf8')) body += String(chunk);
  return body;
}

describe('startServer', () => {
  it.each([false, true])('遅い request と接続の数に上限がある(TLS: %s)', async (tls) => {
    const server = await createNodeServer({
      app: createApp(testOptions),
      host: HOST,
      port: 0,
      tls,
    });

    expect(server).toMatchObject({
      headersTimeout: 20_000,
      requestTimeout: 30_000,
      connectionsCheckingInterval: 5_000,
      maxConnections: 1000,
    });
  });

  it('HTTP で応答する', async () => {
    const server = await start();

    expect(await get(server.port)).toBe('{"status":"ok"}');
  });

  it('TLS が有効なら、自己署名の HTTPS で応答する', async () => {
    const server = await start({ tls: true });

    const result = await new Promise<{ body: string; subject: unknown }>((resolve, reject) => {
      const options = {
        host: HOST,
        port: server.port,
        path: '/api/health',
        agent: false as const,
        rejectUnauthorized: false,
      };
      httpsRequest(options, (response) => {
        // HTTPS の応答の socket は TLSSocket
        const socket = response.socket;
        const subject =
          socket instanceof TLSSocket ? socket.getPeerCertificate().subject.CN : undefined;
        readBody(response).then((body) => {
          resolve({ body, subject });
        }, reject);
      })
        .on('error', reject)
        .end();
    });

    expect(result).toEqual({ body: '{"status":"ok"}', subject: 'groupware-api' });
    await expect(get(server.port)).rejects.toThrow();
  });

  describe('公開 API の本文の期限', () => {
    const echo = defineRoute({
      method: 'post',
      path: '/api/echo',
      access: 'public',
      audit: 'none',
      request: { json: z.strictObject({ text: z.string().max(10) }) },
      response: z.object({ text: z.string() }),
      handler: (_ctx, { json }) => json,
    });
    const app = createApp({ ...testOptions, routes: [echo], publicBodyTimeoutMs: 300 });
    const body = '{"text":"a"}';
    const head = [
      'POST /api/echo HTTP/1.1',
      `Host: ${HOST}`,
      `Origin: ${testOptions.appOrigin}`,
      'Content-Type: application/json',
      `Content-Length: ${String(body.length)}`,
      '',
      '',
    ].join('\r\n');

    /** 本文の先頭を送り、rest があれば後から送る。接続が閉じるまでの応答を返す */
    async function exchange(tls: boolean, first: string, rest?: string): Promise<string> {
      const server = await start({ app, tls });
      const socket = tls
        ? connectTls({ host: HOST, port: server.port, rejectUnauthorized: false })
        : connect(server.port, HOST);
      let received = '';
      socket.setEncoding('utf8').on('data', (chunk) => {
        received += String(chunk);
        // 間に合った応答は keep-alive なので、こちらから閉じる
        if (rest !== undefined && received.endsWith('}')) socket.end();
      });
      socket.write(head + first);
      if (rest !== undefined) setTimeout(() => socket.write(rest), 100);
      await new Promise((resolve, reject) => socket.once('close', resolve).once('error', reject));
      return received;
    }

    it.each([false, true])(
      '送り切らないと 400 を返して閉じる(TLS: %s)',
      async (tls) => {
        const response = await exchange(tls, body.slice(0, 1));

        expect(response).toMatch(/^HTTP\/1\.1 400 /);
        expect(response).toMatch(/\r\nconnection: close\r\n/i);
        expect(response).toContain('"code":"invalid_request"');
      },
      3_000,
    );

    it('期限に間に合えば、遅い本文も受け付ける', async () => {
      const response = await exchange(false, body.slice(0, 1), body.slice(1));

      expect(response).toMatch(/^HTTP\/1\.1 200 /);
      expect(response).toContain(body);
    }, 3_000);
  });

  it('使用中の port では起動に失敗する', async () => {
    const server = await start();

    await expect(start({ port: server.port })).rejects.toThrow('EADDRINUSE');
  });

  it('停止しても、進行中の request は応答し、新しい接続は断る', async () => {
    const { app, received, release } = slowApp();
    const server = await start({ app });
    const response = get(server.port, keepAliveAgent());
    await received;

    const closed = server.close();
    await expect(get(server.port)).rejects.toThrow('ECONNREFUSED');
    release();

    expect(await response).toBe('done');
    // keep-alive の接続を閉じないと、65 秒待つことになる
    expect(await closed).toEqual({ forced: false });
  }, 3_000);

  it('idle の keep-alive の接続は、すぐに閉じる', async () => {
    const server = await start();
    await get(server.port, keepAliveAgent());

    expect(await server.close()).toEqual({ forced: false });
  }, 3_000);

  it('上限を過ぎた request は打ち切る', async () => {
    const { app, received, release } = slowApp();
    const server = await start({ app, shutdownTimeoutMs: 200 });
    const response = expect(get(server.port)).rejects.toThrow();
    await received;

    expect(await server.close()).toEqual({ forced: true });
    await response;
    release();
  }, 3_000);

  it('request を送らない TLS の接続があっても、上限で終わる', async () => {
    const server = await start({ tls: true, shutdownTimeoutMs: 200 });
    const socket = connect(server.port, HOST);
    await new Promise((resolve) => socket.once('connect', resolve));
    socket.on('error', () => undefined);

    expect(await server.close()).toEqual({ forced: false });
    socket.destroy();
  }, 3_000);
});
