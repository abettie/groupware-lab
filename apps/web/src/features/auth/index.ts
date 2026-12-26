import type { FeatureDefinition } from '../../shared/layout/types.ts';

export { identityOf, meQuery } from './api.ts';
export { leaveToLogin } from './leave-to-login.ts';
export { isLoginPath } from './return-path.ts';
export { UserMenu } from './user-menu.tsx';

const loginPage = async () => ({ Component: (await import('./login-page.tsx')).LoginPage });

export const auth: FeatureDefinition = {
  layout: 'public',
  menu: [],
  routes: [
    { path: '/login', lazy: loginPage },
    { path: '/login/:tenantCode', lazy: loginPage },
  ],
};
