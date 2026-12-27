// 設定と再設定のリンク
import { and, eq, gt } from 'drizzle-orm';
import { recordControlAudit } from '../../audit/index.ts';
import type { ControlTx } from '../../db/control.ts';
import { enqueueControl } from '../../jobs/index.ts';
import { mail, type Mail } from '../../mail/index.ts';
import type { ControlContext } from '../../tenant/index.ts';
import { systemPasswordInitialMail, systemPasswordResetMail } from '../mails.ts';
import { linkLifetimeMs } from '../password-links.ts';
import { createSecretToken } from '../secret-token.ts';
import { systemAdminCredentials, systemAdmins, systemAdminTokens } from './control-schema.ts';
import { systemPasswordLinkJob } from './job-types.ts';

/** 作成と再設定。業務の変更と同じ transaction で呼ぶ */
export async function requestSystemPasswordLink(
  ctx: ControlContext,
  tx: ControlTx,
  systemAdminId: string,
): Promise<void> {
  await enqueueControl(ctx, tx, systemPasswordLinkJob, { systemAdminId });
}

/** worker で呼ぶ。有効なシステム管理者がいなければ null */
export async function issueSystemPasswordLink(
  ctx: ControlContext,
  tx: ControlTx,
  systemAdminId: string,
): Promise<Mail | null> {
  const [admin] = await tx
    .select({
      loginId: systemAdmins.loginId,
      email: systemAdmins.email,
      disabledAt: systemAdmins.disabledAt,
      credential: systemAdminCredentials.systemAdminId,
    })
    .from(systemAdmins)
    .leftJoin(systemAdminCredentials, eq(systemAdminCredentials.systemAdminId, systemAdmins.id))
    .where(eq(systemAdmins.id, systemAdminId));
  if (!admin || admin.disabledAt !== null) return null;
  const purpose = admin.credential === null ? 'initial' : 'reset';
  const { token, tokenHash } = createSecretToken();
  const expiresAt = new Date(ctx.now.getTime() + linkLifetimeMs[purpose]);
  const values = { purpose, tokenHash, expiresAt, createdAt: ctx.now } as const;
  // 古いリンクは、使えなくなる
  await tx
    .insert(systemAdminTokens)
    .values({ systemAdminId, ...values })
    .onConflictDoUpdate({ target: systemAdminTokens.systemAdminId, set: values });
  await recordControlAudit(ctx, tx, {
    action: 'system_auth.password_link_issued',
    targetId: systemAdminId,
    detail: { purpose },
    actor: 'system',
  });
  // # より後ろは server に送られず、access log に残らない
  const params = { url: `/system/password/set#token=${token}`, expiresAt };
  return purpose === 'initial'
    ? mail(systemPasswordInitialMail, admin.email, { ...params, loginId: admin.loginId })
    : mail(systemPasswordResetMail, admin.email, params);
}

/** 期限内のリンクの条件 */
export const usableSystemLink = (tokenHash: Buffer, now: Date) =>
  and(eq(systemAdminTokens.tokenHash, tokenHash), gt(systemAdminTokens.expiresAt, now));
