import { auditField, defineAuditActions } from '../common/audit.ts';
import { assignableRoles } from '../common/permission.ts';

export const userActions = defineAuditActions({
  'user.role_changed': {
    label: 'ロールの変更',
    target: 'user',
    fields: { roles: auditField.change(auditField.listOf(assignableRoles)) },
  },
});
