// ロールの変更(docs/design/auth-and-permissions.md 5.1)
import { assignableRoles, permissionsOf } from '@groupware-lab/contract/common/permission';
import type { ReplaceRolesInput, RolesOutput } from '@groupware-lab/contract/user-role';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { recordAudit } from '../audit/index.ts';
import type { TenantTx } from '../db/index.ts';
import { AppError } from '../http/index.ts';
import type { UserContext } from '../tenant/index.ts';
import { userRoles } from './schema/roles.ts';
import { users } from './schema.ts';

/**
 * ユーザーを管理する変更の前に呼ぶ。同じテナントの変更を 1 つずつにして、操作する人を確かめる。
 * 対象を調べないので、自分を対象にできる変更と登録だけが直接使う
 */
export async function lockUserAdmin(ctx: UserContext, tx: TenantTx): Promise<void> {
  // 単独の文で取る。READ COMMITTED なので、次の文は先に終わった変更を読む
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('groupware-lab:user-change'))`);
  // 認証の時の権限は、待つ間に古くなるので使わない
  const actor = await tx
    .select({ disabledAt: users.disabledAt, role: userRoles.role })
    .from(users)
    .leftJoin(userRoles, eq(userRoles.userId, users.id))
    .where(eq(users.id, ctx.user.id));
  if (!actor[0] || actor[0].disabledAt !== null) throw new AppError('unauthenticated');
  const assigned = actor.flatMap(({ role }) => (role === null ? [] : [role]));
  if (!permissionsOf(assigned).has('user.manage')) throw new AppError('forbidden');
}

/**
 * ロールの変更と無効化の前に呼ぶ。操作する人と対象を確かめる。
 * 操作する人は自分を対象にできず、lock の中で管理者であることを確かめ直すので、
 * 同時に互いを外しても、有効なテナント管理者(操作した人)が必ず 1 人は残る
 */
export async function lockUserChange(ctx: UserContext, tx: TenantTx, userId: string) {
  await lockUserAdmin(ctx, tx);
  const [target] = await tx
    .select({ id: users.id, version: users.version, disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.id, userId))
    .for('no key update');
  if (!target) throw new AppError('not_found');
  // 入力の文字列は大文字でも届くので、DB から読んだ ID で比べる
  if (target.id === ctx.user.id) throw new AppError('forbidden');
  return target;
}

/** 重複を除き、正規の順に並べる */
export const normalizeRoles = (roles: readonly string[]) =>
  assignableRoles.filter((role) => roles.includes(role));

export function replaceUserRoles(
  ctx: UserContext,
  userId: string,
  input: ReplaceRolesInput,
): Promise<RolesOutput> {
  return ctx.db.transaction(async (tx) => {
    const target = await lockUserChange(ctx, tx, userId);
    if (target.version !== input.version) throw new AppError('version_conflict');

    const rows = await tx
      .select({ role: userRoles.role })
      .from(userRoles)
      .where(eq(userRoles.userId, target.id));
    const before = normalizeRoles(rows.map(({ role }) => role));
    const after = normalizeRoles(input.roles);
    const removed = before.filter((role) => !after.includes(role));
    const added = after.filter((role) => !before.includes(role));
    if (removed.length === 0 && added.length === 0) {
      return { roles: before, version: target.version };
    }

    if (removed.length > 0) {
      await tx
        .delete(userRoles)
        .where(and(eq(userRoles.userId, target.id), inArray(userRoles.role, removed)));
    }
    if (added.length > 0) {
      await tx.insert(userRoles).values(added.map((role) => ({ userId: target.id, role })));
    }
    const version = target.version + 1;
    await tx.update(users).set({ version, updatedAt: ctx.now }).where(eq(users.id, target.id));
    await recordAudit(ctx, tx, {
      action: 'user.role_changed',
      targetId: target.id,
      detail: { roles: { before, after } },
    });
    return { roles: after, version };
  });
}
