import { auditField, defineAuditActions } from '../common/audit.ts';

export const loginFailureReasons = ['invalid_credentials', 'user_disabled'] as const;

export const authActions = defineAuditActions({
  'auth.login_succeeded': { label: 'ログイン', target: 'user', fields: {} },
  'auth.login_failed': {
    label: 'ログインの失敗',
    target: 'user',
    targetOptional: true,
    fields: { reason: auditField.oneOf(loginFailureReasons) },
  },
  // 制限中の試行は記録しないので、始まりだけを残す
  'auth.login_blocked': {
    label: 'ログインの制限の開始',
    target: 'user',
    targetOptional: true,
    fields: { seconds: auditField.count() },
  },
  'auth.logged_out': { label: 'ログアウト', target: 'user', fields: {} },
});
