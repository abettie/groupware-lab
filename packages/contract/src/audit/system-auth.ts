import { auditField, defineAuditActions } from '../common/audit.ts';
import { loginFailureReasons } from './auth.ts';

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
});
