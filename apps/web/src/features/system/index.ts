import type { FeatureDefinition } from '../../shared/layout/types.ts';

export { systemMeQuery } from './api.ts';
export { isSystemLoginPath } from './return-path.ts';
export { SystemAccountMenu } from './system-account-menu.tsx';

/** ログインの前の画面 */
export const systemAuth: FeatureDefinition = {
  layout: 'public',
  menu: [],
  routes: [
    {
      path: '/system/login',
      lazy: async () => ({ Component: (await import('./login-page.tsx')).SystemLoginPage }),
    },
    {
      path: '/system/password/set',
      lazy: async () => ({
        Component: (await import('./set-password-page.tsx')).SystemSetPasswordPage,
      }),
    },
  ],
};

export const system: FeatureDefinition = {
  layout: 'system',
  menu: [
    { section: 'system', label: 'テナント管理', to: '/system/tenants', permission: null },
    { section: 'system', label: '監査ログ', to: '/system/audit-logs', permission: null },
  ],
  routes: [
    {
      path: '/system/tenants',
      lazy: async () => ({ Component: (await import('./tenant-list-page.tsx')).TenantListPage }),
    },
    {
      path: '/system/audit-logs',
      lazy: async () => ({ Component: (await import('./audit-log-page.tsx')).AuditLogPage }),
    },
  ],
};
