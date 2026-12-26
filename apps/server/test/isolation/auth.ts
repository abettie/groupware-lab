import { eq } from 'drizzle-orm';
import { authRoutes } from '../../src/platform/auth/index.ts';
import { users } from '../../src/platform/auth/schema.ts';
import { defineIsolationCases } from '../support/isolation.ts';

const [, logout, me] = authRoutes;

export default defineIsolationCases({
  setup: async (ctx) => {
    const [user] = await ctx.db
      .select({ id: users.id, loginId: users.loginId, displayName: users.displayName })
      .from(users)
      .where(eq(users.id, ctx.user.id));
    return { ...user, tenantCode: ctx.tenant.code };
  },
  cases: [
    { route: logout, request: () => ({}) },
    { route: me, request: () => ({}) },
  ],
});
