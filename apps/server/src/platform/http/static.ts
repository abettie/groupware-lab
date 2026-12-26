import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Context, Hono, MiddlewareHandler } from 'hono';

// file 名に内容の hash が入るので、書き換わらない
const IMMUTABLE = 'public, max-age=31536000, immutable';

const isApi = (path: string) => path === '/api' || path.startsWith('/api/');

const cacheAs = (value: string) => (_path: string, c: Context) => {
  c.header('Cache-Control', value);
};

// serveStatic の onFound は 416 でも呼ばれるので、応答を見てから付ける
const cacheWhenServed: MiddlewareHandler = async (c, next) => {
  await next();
  if (c.res.ok) c.header('Cache-Control', IMMUTABLE);
};

/** 画面の build 結果を配信する。API の route より後に呼ぶ */
export function serveWeb(app: Hono, distDir: string): void {
  if (!existsSync(join(distDir, 'index.html'))) {
    throw new Error('WEB_DIST_DIR に index.html がありません');
  }
  const assets = serveStatic({ root: distDir });
  // ない file に index.html を返すと、古い版の script の読み込みが分かりにくく失敗する
  app.get('/assets/*', cacheWhenServed, assets, (c) => c.notFound());

  const index = serveStatic({ root: distDir, path: 'index.html', onFound: cacheAs('no-cache') });
  app.get('*', (c, next) => (isApi(c.req.path) ? next() : index(c, next)));
}
