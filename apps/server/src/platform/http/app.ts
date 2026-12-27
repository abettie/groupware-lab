import { HealthOutput } from '@groupware-lab/contract/common/health';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { defineRoute } from './define-route.ts';
import { serveRoutes, type ServeOptions } from './serve-routes.ts';
import { serveWeb } from './static.ts';

/** route を外から足せないように、公開するのは request の入口だけにする */
export type App = Pick<Hono, 'fetch' | 'request'>;

const health = defineRoute({
  method: 'get',
  path: '/api/health',
  access: 'public',
  response: HealthOutput,
  handler: () => ({ status: 'ok' as const }),
});

export interface AppOptions extends ServeOptions {
  webDistDir?: string | undefined;
  /** ブラウザーがファイルを送る S3 の origin */
  uploadOrigin?: string | undefined;
}

export function createApp({ webDistDir, uploadOrigin, ...options }: AppOptions): App {
  const app = new Hono();

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", ...(uploadOrigin === undefined ? [] : [uploadOrigin])],
        scriptSrc: ["'self'"],
        // Mantine が <style> で変数を入れる
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
      },
      strictTransportSecurity: 'max-age=15552000; includeSubDomains',
      referrerPolicy: 'no-referrer',
      // hono の既定の SAMEORIGIN は frame-ancestors 'none' より緩いためそろえる
      xFrameOptions: 'DENY',
    }),
  );
  app.use('/api/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
  });

  serveRoutes(app, { ...options, routes: [health, ...options.routes] });

  if (webDistDir !== undefined) serveWeb(app, webDistDir);

  return app;
}
