import { auditField, defineAuditActions } from '../common/audit.ts';

/** DB の user_roles に保存するロール。member は全員なので保存しない */
const roles = ['announcer', 'tenant_admin'] as const;

export const userActions = defineAuditActions({
  'user.role_changed': {
    label: 'ロールの変更',
    target: 'user',
    fields: { roles: auditField.change(auditField.listOf(roles)) },
  },
});
