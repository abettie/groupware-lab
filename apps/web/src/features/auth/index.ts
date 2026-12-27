import type { FeatureDefinition } from '../../shared/layout/types.ts';

export { identityOf, meQuery } from './api.ts';
export { leaveToLogin } from './leave-to-login.ts';
export { isLoginPath } from './return-path.ts';
export { UserMenu } from './user-menu.tsx';

const loginPage = async () => ({ Component: (await import('./login-page.tsx')).LoginPage });

const forgotPage = async () => ({
  Component: (await import('./forgot-password-page.tsx')).ForgotPasswordPage,
});
const setPage = async () => ({
  Component: (await import('./set-password-page.tsx')).SetPasswordPage,
});
const accountPage = async () => ({
  Component: (await import('./account-page.tsx')).AccountPage,
});

export const auth: FeatureDefinition = {
  layout: 'public',
  menu: [],
  routes: [
    { path: '/login', lazy: loginPage },
    { path: '/login/:tenantCode', lazy: loginPage },
    { path: '/password/forgot', lazy: forgotPage },
    { path: '/password/set', lazy: setPage },
  ],
};

/** ログインした後の、自分の設定 */
export const account: FeatureDefinition = {
  menu: [{ section: 'me', label: '自分の設定', to: '/me', permission: null }],
  routes: [{ path: '/me', lazy: accountPage }],
};
