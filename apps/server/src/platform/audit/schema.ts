import { sql } from 'drizzle-orm';
import { tenantTable } from '../db/index.ts';
import { auditColumns, auditConstraints } from './columns.ts';

export const auditLogs = tenantTable.appendOnly(
  'audit_logs',
  auditColumns(['user', 'system', 'ops', 'anonymous']),
  (table) =>
    auditConstraints(
      'audit_logs',
      table,
      sql`${table.actorType} IN ('user', 'system', 'ops', 'anonymous')`,
      sql`${table.actorType} = 'user'`,
    ),
);
