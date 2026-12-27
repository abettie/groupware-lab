import { auditField, defineAuditActions } from '../common/audit.ts';

export const tenantActions = defineAuditActions({
  'tenant.created': {
    label: 'テナントの作成',
    target: 'tenant',
    fields: { code: auditField.name(), name: auditField.name() },
  },
  'tenant.provisioned': { label: 'テナントの利用開始', target: 'tenant', fields: {} },
  // テナントのユーザーの ID は、共通 DB に残さない
  'tenant.admin_link_requested': {
    label: 'テナント管理者への招待の再送',
    target: 'tenant',
    fields: {},
  },
  'tenant.suspended': { label: 'テナントの停止', target: 'tenant', fields: {} },
  'tenant.resumed': { label: 'テナントの再開', target: 'tenant', fields: {} },
});
