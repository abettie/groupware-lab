import { randomUUID } from 'node:crypto';
import { users } from '../../src/platform/auth/schema.ts';
import { userAdminRoutes } from '../../src/features/user-admin/routes.ts';
import { defineIsolationCases } from '../support/isolation.ts';

const [list, detail, create, update, disable, enable, passwordLink] = userAdminRoutes;

const values = () => {
  const loginId = `u-${randomUUID()}`;
  return { loginId, displayName: `name ${loginId}`, email: `${loginId}@test.example` };
};

export default defineIsolationCases({
  setup: async (ctx) => {
    // 操作の相手。自分は無効にできない
    const insert = async (disabledAt: Date | null) => {
      const input = values();
      const [user] = await ctx.db
        .insert(users)
        .values({ ...input, disabledAt })
        .returning({ id: users.id, version: users.version });
      if (!user) throw new Error('ユーザーを作れません');
      return { ...input, ...user };
    };
    return { active: await insert(null), disabled: await insert(ctx.now), added: values() };
  },
  cases: [
    { route: list, request: () => ({ query: {} }) },
    { route: detail, request: (d) => ({ params: { userId: d.active.id } }) },
    { route: create, request: (d) => ({ json: d.added }) },
    {
      route: update,
      request: (d) => ({
        params: { userId: d.active.id },
        json: { version: d.active.version, displayName: `new ${d.added.loginId}` },
      }),
    },
    {
      route: disable,
      request: (d) => ({
        params: { userId: d.active.id },
        json: { version: d.active.version },
      }),
    },
    {
      route: enable,
      request: (d) => ({
        params: { userId: d.disabled.id },
        json: { version: d.disabled.version },
      }),
    },
    { route: passwordLink, request: (d) => ({ params: { userId: d.active.id } }) },
  ],
});
