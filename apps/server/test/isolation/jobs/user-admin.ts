import { randomUUID } from 'node:crypto';
import { recordAudit } from '../../../src/platform/audit/index.ts';
import { userAdminJobs } from '../../../src/features/user-admin/jobs.ts';
import { defineJobIsolationCases } from '../../support/job-isolation.ts';

const [previousEmail] = userAdminJobs;

export default defineJobIsolationCases({
  setup: async (ctx) => {
    const before = `old-${randomUUID()}@test.example`;
    const auditLogId = await ctx.db.transaction((tx) =>
      recordAudit(ctx, tx, {
        action: 'user.email_changed',
        targetId: randomUUID(),
        detail: { email: { before, after: `new-${before}` } },
      }),
    );
    return { auditLogId, before };
  },
  cases: [{ handler: previousEmail, data: (d) => ({ auditLogId: d.auditLogId }) }],
});
