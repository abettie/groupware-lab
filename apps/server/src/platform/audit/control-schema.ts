import { sql } from 'drizzle-orm';
import { controlTable } from '../db/control.ts';
import { auditColumns, auditConstraints } from './columns.ts';

export const controlAuditLogs = controlTable.appendOnly(
  'control_audit_logs',
  auditColumns(['system_admin', 'system', 'ops', 'anonymous']),
  (table) =>
    auditConstraints(
      'control_audit_logs',
      table,
      sql`${table.actorType} IN ('system_admin', 'system', 'ops', 'anonymous')`,
      sql`${table.actorType} = 'system_admin'`,
    ),
);
