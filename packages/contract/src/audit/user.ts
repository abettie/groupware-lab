import { auditField, defineAuditActions } from '../common/audit.ts';
import { assignableRoles } from '../common/permission.ts';

export const userActions = defineAuditActions({
  'user.created': {
    label: 'ユーザーの作成',
    target: 'user',
    fields: {
      loginId: auditField.name(),
      displayName: auditField.name(),
      email: auditField.name(),
    },
  },
  'user.email_corrected': {
    label: 'メールアドレスの訂正',
    target: 'user',
    fields: { email: auditField.change(auditField.name()) },
  },
  'user.role_changed': {
    label: 'ロールの変更',
    target: 'user',
    fields: { roles: auditField.change(auditField.listOf(assignableRoles)) },
  },
});
