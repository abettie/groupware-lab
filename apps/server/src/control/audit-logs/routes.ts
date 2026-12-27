import { SystemAuditListOutput, SystemAuditQuery } from '@groupware-lab/contract/system-audit';
import { defineRoute, type AnyRoute } from '../../platform/http/index.ts';
import { listAuditLogs } from './service.ts';

const list = defineRoute({
  method: 'get',
  path: '/api/system/audit-logs',
  access: 'system_admin',
  request: { query: SystemAuditQuery },
  response: SystemAuditListOutput,
  handler: (ctx, { query }) => listAuditLogs(ctx, query),
});

export const auditLogRoutes = [list] as const satisfies readonly AnyRoute[];
