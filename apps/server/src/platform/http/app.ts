import { HealthOutput } from '@groupware-lab/contract/common/health';
import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';

/** route を外から足せないように、公開するのは request の入口だけにする */
export type App = Pick<Hono, 'fetch' | 'request'>;

export function createApp(): App {
  const app = new Hono();

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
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

  return app;
}
