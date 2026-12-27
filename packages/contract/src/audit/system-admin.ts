import { auditField, defineAuditActions } from '../common/audit.ts';

export const systemAdminActions = defineAuditActions({
  'system_admin.created': {
    label: 'システム管理者の作成',
    target: 'system_admin',
    fields: { loginId: auditField.name(), email: auditField.name() },
  },
  'system_admin.password_link_requested': {
    label: 'システム管理者の再設定',
    target: 'system_admin',
    fields: {},
  },
  'system_admin.disabled': {
    label: 'システム管理者の無効化',
    target: 'system_admin',
    fields: {},
  },
});
