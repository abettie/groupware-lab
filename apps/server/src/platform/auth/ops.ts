// テナント管理者の登録と招待の再送。操作する人がいないので、認可を確かめない。
// platform/ops だけが参照できる(tools/lint/dependency-cruiser.js)
import type { InitialAdmin } from '@groupware-lab/contract/tenant';
import { and, eq } from 'drizzle-orm';
import { recordAudit } from '../audit/index.ts';
import type { TenantTx } from '../db/index.ts';
import type { TenantContext } from '../tenant/index.ts';
import { requestPasswordLink, revokePasswordLinks } from './password-links.ts';
import { userCredentials } from './schema/credentials.ts';
import { userRoles } from './schema/roles.ts';
import { users } from './schema.ts';

/** 招待中のテナント管理者を作る。同じログイン ID がいれば、何も変えない */
export async function registerTenantAdmin(
  ctx: TenantContext,
  tx: TenantTx,
  { loginId, displayName, email }: InitialAdmin,
): Promise<void> {
  const [same] = await tx.select({ id: users.id }).from(users).where(eq(users.loginId, loginId));
  if (same) return;
  // すでに使われているテナントが作成待ちに戻されても、管理者を足さない
  const [other] = await tx.select({ id: users.id }).from(users).limit(1);
  if (other) throw new Error('ユーザーのいるテナントには、最初の管理者を登録できません');
  const [user] = await tx
    .insert(users)
    .values({ loginId, displayName, email, createdAt: ctx.now, updatedAt: ctx.now })
    .onConflictDoNothing({ target: users.loginId })
    .returning({ id: users.id });
  if (!user) return;
  await tx.insert(userRoles).values({ userId: user.id, role: 'tenant_admin' });
  await recordAudit(ctx, tx, {
    action: 'user.created',
    targetId: user.id,
    detail: { loginId, displayName, email },
    actor: 'ops',
  });
  await recordAudit(ctx, tx, {
    action: 'user.role_changed',
    targetId: user.id,
    detail: { roles: { before: [], after: ['tenant_admin'] } },
    actor: 'ops',
  });
  await requestPasswordLink(ctx, tx, user.id);
}

/**
 * 有効なテナント管理者に、設定用のメールを送る。対象でなければ error。
 * newEmail を渡すと、利用が始まる前に限って、宛先を直してから送る。
 * beforeRequest は、対象を確かめた後、テナントの DB を変える前に呼ぶ
 */
export async function requestTenantAdminLink(
  ctx: TenantContext,
  { loginId, newEmail }: { loginId: string; newEmail?: string | undefined },
  beforeRequest: () => Promise<void>,
): Promise<string> {
  return ctx.db.transaction(async (tx) => {
    // ロールの変更と無効化も、この行を lock する
    const [user] = await tx
      .select({
        id: users.id,
        email: users.email,
        version: users.version,
        disabledAt: users.disabledAt,
      })
      .from(users)
      .where(eq(users.loginId, loginId))
      .for('no key update');
    if (!user) throw new Error('ユーザーがいません');
    if (user.disabledAt !== null) throw new Error('無効なユーザーです');
    const [role] = await tx
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(and(eq(userRoles.userId, user.id), eq(userRoles.role, 'tenant_admin')));
    if (!role) throw new Error('テナント管理者ではありません');
    if (newEmail !== undefined) {
      // 行の lock の後の別の文なので、先に終わった設定が見える
      const [used] = await tx
        .select({ userId: userCredentials.userId })
        .from(userCredentials)
        .limit(1);
      if (used) throw new Error('利用を始めたテナントのメールアドレスは変えられません');
    }
    await beforeRequest();
    if (newEmail !== undefined) {
      await tx
        .update(users)
        .set({ email: newEmail, updatedAt: ctx.now, version: user.version + 1 })
        .where(eq(users.id, user.id));
      // 誤った宛先に届いたリンクを、すぐに使えなくする
      await revokePasswordLinks(tx, user.id);
      await recordAudit(ctx, tx, {
        action: 'user.email_corrected',
        targetId: user.id,
        detail: { email: { before: user.email, after: newEmail } },
        actor: 'ops',
      });
    }
    await recordAudit(ctx, tx, {
      action: 'auth.password_link_requested',
      targetId: user.id,
      actor: 'ops',
    });
    await requestPasswordLink(ctx, tx, user.id);
    return user.id;
  });
}
