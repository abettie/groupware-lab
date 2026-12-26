import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { testOptions } from './test-options.ts';
import { startServer, type RunningServer } from './server.ts';

const INDEX = '<!doctype html><title>index</title>';
const SCRIPT = 'console.log(1);';
const SECRET = 'outside-of-dist';
const IMMUTABLE = 'public, max-age=31536000, immutable';

const root = mkdtempSync(join(tmpdir(), 'gwlab-static-'));
const dist = join(root, 'dist');
mkdirSync(join(dist, 'assets'), { recursive: true });
writeFileSync(join(dist, 'index.html'), INDEX);
writeFileSync(join(dist, 'assets/app-abc123.js'), SCRIPT);
writeFileSync(join(root, 'secret.txt'), SECRET);

const app = createApp({ ...testOptions, webDistDir: dist });
let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ app, host: '127.0.0.1', port: 0, tls: false });
});

afterAll(async () => {
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

/** URL の正規化を通さずに、path をそのまま送る */
function rawGet(path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const options = { host: '127.0.0.1', port: server.port, path, agent: false as const };
    request(options, (response) => {
      let body = '';
      response.setEncoding('utf8').on('data', (chunk: string) => (body += chunk));
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body });
      });
    })
      .on('error', reject)
      .end();
  });
}

describe('画面の配信', () => {
  it.each(['/', '/schedule', '/schedule/1/edit', '/apis', '/index.html'])(
    '%s は index.html を no-cache で返す',
    async (path) => {
      const res = await app.request(path);

      expect(res.status).toBe(200);
      expect(await res.text()).toBe(INDEX);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(res.headers.get('cache-control')).toBe('no-cache');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    },
  );

  it('assets は長く cache させる', async () => {
    const res = await app.request('/assets/app-abc123.js');

    expect(res.status).toBe(200);
    expect(await res.text()).toBe(SCRIPT);
    expect(res.headers.get('content-type')).toContain('javascript');
    expect(res.headers.get('cache-control')).toBe(IMMUTABLE);
  });

  it('範囲の指定には、返せた場合だけ immutable を付ける', async () => {
    const partial = await app.request('/assets/app-abc123.js', { headers: { range: 'bytes=0-3' } });
    const outside = await app.request('/assets/app-abc123.js', {
      headers: { range: 'bytes=999-' },
    });

    expect(partial.status).toBe(206);
    expect(partial.headers.get('cache-control')).toBe(IMMUTABLE);
    expect(outside.status).toBe(416);
    expect(outside.headers.get('cache-control')).toBeNull();
  });

  it('HEAD は本文なしで同じ header を返す', async () => {
    const res = await app.request('/schedule', { method: 'HEAD' });

    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it.each(['/assets/none.js', '/assets', '/assets/'])('%s は 404', async (path) => {
    const res = await app.request(path);

    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('<!doctype');
    expect(res.headers.get('cache-control')).toBeNull();
  });

  it.each(['/api', '/api/unknown', '/api/assets/app-abc123.js'])(
    '%s は画面を返さず 404',
    async (path) => {
      const res = await app.request(path);

      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain('<!doctype');
    },
  );

  it('未知の API は no-store のまま', async () => {
    const res = await app.request('/api/unknown');

    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('%s は 404', async (method) => {
    expect((await app.request('/schedule', { method })).status).toBe(404);
    expect((await app.request('/assets/app-abc123.js', { method })).status).toBe(404);
  });

  it.each([
    '/../secret.txt',
    '/assets/../../secret.txt',
    '/assets/%2e%2e/%2e%2e/secret.txt',
    '/assets/%2E%2E%2F%2E%2E%2Fsecret.txt',
    '/assets/..%2f..%2fsecret.txt',
    '/assets/..\\..\\secret.txt',
    '/assets/%5c..%5c..%5csecret.txt',
    '/assets/%252e%252e/%252e%252e/secret.txt',
    '/assets//../..//secret.txt',
    '/assets/%00',
    '/assets/app-abc123.js%00.png',
    '/assets/%',
    '/assets/%zz',
    '/assets/%c0%ae%c0%ae/secret.txt',
    '/%00',
    '/%ff',
  ])('%s で directory の外を読めず、500 にもならない', async (path) => {
    const res = await rawGet(path);

    expect([200, 400, 404]).toContain(res.status);
    expect(res.body).not.toContain(SECRET);
    // 200 は SPA の画面だけ
    if (res.status === 200) expect(res.body).toBe(INDEX);
  });

  it('index.html がない directory を指定すると起動に失敗する', () => {
    expect(() => createApp({ ...testOptions, webDistDir: join(dist, 'assets') })).toThrow(
      'WEB_DIST_DIR',
    );
  });
});
