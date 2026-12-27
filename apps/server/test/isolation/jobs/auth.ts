import { randomUUID } from 'node:crypto';
import { authTenantJobs } from '../../../src/platform/auth/index.ts';
import { users } from '../../../src/platform/auth/schema.ts';
import { defineJobIsolationCases } from '../../support/job-isolation.ts';

const [passwordReset, passwordLink, passwordChanged] = authTenantJobs;

export default defineJobIsolationCases({
  setup: async (ctx) => {
    const loginId = `u-${randomUUID()}`;
    const [user] = await ctx.db
      .insert(users)
      .values({ loginId, displayName: `name ${loginId}`, email: `${loginId}@test.example` })
      .returning({ userId: users.id });
    if (!user) throw new Error('ユーザーを作れません');
    return { ...user, loginId };
  },
  cases: [
    { handler: passwordReset, data: (d) => ({ loginId: d.loginId }) },
    { handler: passwordLink, data: (d) => ({ userId: d.userId }) },
    {
      handler: passwordChanged,
      data: (d) => ({ userId: d.userId, changedAt: '2026-06-01T00:00:00.000Z' }),
    },
  ],
});
