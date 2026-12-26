// createApp のテストで使う、誰も認証しない既定の options
import type { ServeOptions } from './serve-routes.ts';

export const testOptions: ServeOptions = {
  routes: [],
  authenticator: {
    authenticateUser: () => Promise.resolve(undefined),
    authenticateSystem: () => Promise.resolve(undefined),
  },
  clock: () => new Date(0),
  onError: () => undefined,
};
