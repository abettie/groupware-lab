import { HealthOutput } from '@groupware-lab/contract/common/health';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { serveWeb } from './static.ts';

/** route を外から足せないように、公開するのは request の入口だけにする */
export type App = Pick<Hono, 'fetch' | 'request'>;

export function createApp({ webDistDir }: { webDistDir?: string | undefined } = {}): App {
  const app = new Hono();

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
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

  app.get('/api/health', (c) => c.json(HealthOutput.parse({ status: 'ok' })));

  if (webDistDir !== undefined) serveWeb(app, webDistDir);

  return app;
}
