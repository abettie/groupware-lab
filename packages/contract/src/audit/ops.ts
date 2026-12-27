import { auditField, defineAuditActions } from '../common/audit.ts';

export const opsActions = defineAuditActions({
  'ops.migrated': {
    label: 'migration',
    target: null,
    fields: {
      migrated: auditField.count(),
      pending: auditField.count(),
      failed: auditField.flag(),
    },
  },
  // 対象がないのは、共通 DB の job
  'ops.jobs_redriven': {
    label: '失敗した job の戻し',
    target: 'tenant',
    targetOptional: true,
    fields: { count: auditField.count() },
  },
});
