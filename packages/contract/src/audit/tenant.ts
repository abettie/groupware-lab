import { defineAuditActions } from '../common/audit.ts';

export const tenantActions = defineAuditActions({
  'tenant.suspended': { label: 'テナントの停止', target: 'tenant', fields: {} },
  'tenant.resumed': { label: 'テナントの再開', target: 'tenant', fields: {} },
});
