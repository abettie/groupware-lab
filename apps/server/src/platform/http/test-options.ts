// createApp のテストで使う、誰も認証しない既定の options
import type { Logger } from '../log/index.ts';
import type { ServeOptions } from './serve-routes.ts';

const silent: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => silent,
};

export const testOptions: ServeOptions = {
  routes: [],
  authenticator: {
    authenticateUser: () => Promise.resolve(undefined),
    authenticateSystem: () => Promise.resolve(undefined),
  },
  clock: () => new Date(0),
  log: silent,
  appOrigin: 'http://app.example',
  trustedProxyHops: 0,
};
