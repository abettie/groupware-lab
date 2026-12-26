import { auditField, defineAuditActions } from '../common/audit.ts';

export const loginFailureReasons = [
  'invalid_credentials',
  'user_disabled',
  'rate_limited',
] as const;

export const authActions = defineAuditActions({
  'auth.login_succeeded': { label: 'ログイン', target: 'user', fields: {} },
  'auth.login_failed': {
    label: 'ログインの失敗',
    target: 'user',
    targetOptional: true,
    fields: { reason: auditField.oneOf(loginFailureReasons) },
  },
});
