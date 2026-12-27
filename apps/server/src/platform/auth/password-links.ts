// パスワードの設定と再設定のリンクの発行と使用。lock の順は users → user_tokens → user_credentials
import { and, eq, gt, isNull, type SQL } from 'drizzle-orm';
import { recordAudit } from '../audit/index.ts';
import type { TenantTx } from '../db/index.ts';
import { enqueue } from '../jobs/index.ts';
import { mail, type Mail } from '../mail/index.ts';
import type { TenantContext } from '../tenant/index.ts';
import { passwordLinkJob } from './job-types.ts';
import { passwordInitialMail, passwordResetMail } from './mails.ts';
import { userCredentials } from './schema/credentials.ts';
import { userTokens } from './schema/tokens.ts';
import { users } from './schema.ts';
import { createSecretToken } from './secret-token.ts';

const HOUR = 60 * 60 * 1000;

/** リンクの期限。初回は、週末をまたいでも使えるようにする */
export const linkLifetimeMs = { initial: 72 * HOUR, reset: HOUR };

/** 招待と、管理者による送信。業務の変更と同じ transaction で呼ぶ */
export async function requestPasswordLink(
  ctx: TenantContext,
  tx: TenantTx,
  userId: string,
): Promise<void> {
  await enqueue(ctx, tx, passwordLinkJob, { userId });
}

/** 使っていないリンクを無効にする。先に users の行を lock する */
export async function revokePasswordLinks(tx: TenantTx, userId: string): Promise<void> {
  await tx.delete(userTokens).where(eq(userTokens.userId, userId));
}

/** worker で呼ぶ。有効なユーザーがいなければ null */
export async function issuePasswordLink(
  ctx: TenantContext,
  tx: TenantTx,
  target: SQL,
): Promise<Mail | null> {
  const [user] = await tx
    .select({
      id: users.id,
      loginId: users.loginId,
      email: users.email,
      disabledAt: users.disabledAt,
    })
    .from(users)
    .where(target)
    .for('no key update');
  if (!user || user.disabledAt !== null) return null;
  const [credential] = await tx
    .select({ userId: userCredentials.userId })
    .from(userCredentials)
    .where(eq(userCredentials.userId, user.id));
  const purpose = credential ? 'reset' : 'initial';
  const { token, tokenHash } = createSecretToken();
  const expiresAt = new Date(ctx.now.getTime() + linkLifetimeMs[purpose]);
  // 同じ用途の古いリンクは、使えなくなる
  await tx
    .insert(userTokens)
    .values({ userId: user.id, purpose, tokenHash, expiresAt, createdAt: ctx.now })
    .onConflictDoUpdate({
      target: [userTokens.userId, userTokens.purpose],
      set: { tokenHash, expiresAt, createdAt: ctx.now },
    });
  await recordAudit(ctx, tx, {
    action: 'auth.password_link_issued',
    targetId: user.id,
    detail: { purpose },
    actor: 'system',
  });
  // # より後ろは server に送られず、access log に残らない
  const link = { url: `/password/set#tenant=${ctx.tenant.code}&token=${token}`, expiresAt };
  return purpose === 'initial'
    ? mail(passwordInitialMail, user.email, { ...link, loginId: user.loginId })
    : mail(passwordResetMail, user.email, link);
}

const usable = (tokenHash: Buffer, now: Date) =>
  and(eq(userTokens.tokenHash, tokenHash), gt(userTokens.expiresAt, now));

/** 期限内で、ユーザーが有効なリンクの持ち主。使用済みにはしない */
export async function findPasswordLink(ctx: TenantContext, tokenHash: Buffer) {
  const [row] = await ctx.db
    .select({ userId: users.id, loginId: users.loginId })
    .from(userTokens)
    .innerJoin(users, eq(users.id, userTokens.userId))
    .where(and(usable(tokenHash, ctx.now), isNull(users.disabledAt)));
  return row;
}

/** 行を消して使用済みにする。使えなければ undefined。先に users の行を lock する */
export async function consumePasswordLink(tx: TenantTx, tokenHash: Buffer, now: Date) {
  const [used] = await tx
    .delete(userTokens)
    .where(usable(tokenHash, now))
    .returning({ userId: userTokens.userId, purpose: userTokens.purpose });
  return used;
}
