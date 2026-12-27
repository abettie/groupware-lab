import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { authRoutes } from '../../src/platform/auth/index.ts';
import { users } from '../../src/platform/auth/schema.ts';
import { defineIsolationCases } from '../support/isolation.ts';

const [, logout, me, replaceRoles] = authRoutes;

export default defineIsolationCases({
  setup: async (ctx) => {
    const [user] = await ctx.db
      .select({ id: users.id, loginId: users.loginId, displayName: users.displayName })
      .from(users)
      .where(eq(users.id, ctx.user.id));
    // ロールを変える相手。自分のロールは変えられない
    const loginId = `u-${randomUUID()}`;
    const [target] = await ctx.db
      .insert(users)
      .values({ loginId, displayName: `name ${loginId}`, email: `${loginId}@test.example` })
      .returning({ id: users.id, version: users.version });
    if (!target) throw new Error('ユーザーを作れません');
    return { ...user, tenantCode: ctx.tenant.code, target };
  },
  cases: [
    { route: logout, request: () => ({}) },
    { route: me, request: () => ({}) },
    {
      route: replaceRoles,
      request: (d) => ({
        params: { userId: d.target.id },
        json: { roles: ['announcer' as const], version: d.target.version },
      }),
    },
  ],
});
