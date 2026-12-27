import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { authRoutes, hashPassword } from '../../src/platform/auth/index.ts';
import { userCredentials } from '../../src/platform/auth/schema/credentials.ts';
import { users } from '../../src/platform/auth/schema.ts';
import { defineIsolationCases } from '../support/isolation.ts';

const [, logout, me, replaceRoles, , , changePassword] = authRoutes;

/** ログインした時の session_stamp。変更の case の後に戻して、同じ session を使い続ける */
const stamps = new Map<string, string>();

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
    // 変更の case の現在のパスワード。前の実行で変わった値を戻す
    const password = `current password ${randomUUID()}`;
    const [credential] = await ctx.db
      .select({ sessionStamp: userCredentials.sessionStamp })
      .from(userCredentials)
      .where(eq(userCredentials.userId, ctx.user.id));
    const actor = `${ctx.tenant.id}:${ctx.user.id}`;
    const sessionStamp = stamps.get(actor) ?? credential?.sessionStamp;
    if (!sessionStamp) throw new Error('パスワードがありません');
    stamps.set(actor, sessionStamp);
    await ctx.db
      .update(userCredentials)
      .set({ passwordHash: await hashPassword(password), sessionStamp })
      .where(eq(userCredentials.userId, ctx.user.id));
    return { ...user, tenantCode: ctx.tenant.code, target, password };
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
    {
      route: changePassword,
      request: (d) => ({
        json: { currentPassword: d.password, newPassword: `new password ${randomUUID()}` },
      }),
    },
  ],
});
