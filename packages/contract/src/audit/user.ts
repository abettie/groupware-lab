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
      phoneNumber: auditField.optional(auditField.name()),
    },
  },
  'user.updated': {
    label: 'ユーザーの変更',
    target: 'user',
    // 変えた項目だけを残す
    fields: {
      displayName: auditField.optional(auditField.change(auditField.name())),
      phoneNumber: auditField.optional(auditField.change(auditField.name())),
    },
  },
  'user.email_changed': {
    label: 'メールアドレスの変更',
    target: 'user',
    fields: { email: auditField.change(auditField.name()) },
  },
  'user.disabled': { label: 'ユーザーの無効化', target: 'user', fields: {} },
  'user.enabled': { label: 'ユーザーの再有効化', target: 'user', fields: {} },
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
