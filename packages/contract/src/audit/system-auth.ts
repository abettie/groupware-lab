import { auditField, defineAuditActions } from '../common/audit.ts';
import { loginFailureReasons, passwordPurposes } from './auth.ts';

export const systemAuthActions = defineAuditActions({
  'system_auth.login_succeeded': {
    label: 'システム管理者のログイン',
    target: 'system_admin',
    fields: {},
  },
  'system_auth.login_failed': {
    label: 'システム管理者のログインの失敗',
    target: 'system_admin',
    targetOptional: true,
    fields: { reason: auditField.oneOf(loginFailureReasons) },
  },
  'system_auth.login_blocked': {
    label: 'システム管理者のログインの制限の開始',
    target: 'system_admin',
    targetOptional: true,
    fields: { seconds: auditField.count() },
  },
  'system_auth.logged_out': {
    label: 'システム管理者のログアウト',
    target: 'system_admin',
    fields: {},
  },
  'system_auth.password_link_issued': {
    label: 'システム管理者のパスワードの設定用のメールの送信',
    target: 'system_admin',
    fields: { purpose: auditField.oneOf(passwordPurposes) },
  },
  'system_auth.password_set': {
    label: 'システム管理者のパスワードの設定',
    target: 'system_admin',
    fields: { purpose: auditField.oneOf(passwordPurposes) },
  },
});
