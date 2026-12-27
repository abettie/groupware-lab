// リンクからのパスワードの設定
import { randomUUID } from 'node:crypto';
import type { SetSystemPasswordInput } from '@groupware-lab/contract/system-auth';
import { and, eq, isNull } from 'drizzle-orm';
import { recordControlAudit } from '../../audit/index.ts';
import { enqueueControl } from '../../jobs/index.ts';
import type { PublicContext } from '../../tenant/index.ts';
import type { PasswordPolicy } from '../password-policy.ts';
import { rejectLink } from '../passwords.ts';
import type { AuthRuntime } from '../runtime.ts';
import { hashSecretToken } from '../secret-token.ts';
import { ipThrottleKey, settleSuccess, systemThrottleKeys } from '../throttle.ts';
import {
  systemAdminCredentials,
  systemAdmins,
  systemAdminTokens,
  systemSessions,
} from './control-schema.ts';
import { systemPasswordChangedJob } from './job-types.ts';
import { usableSystemLink } from './password-links.ts';

export interface SystemPasswordService {
  set(ctx: PublicContext, input: SetSystemPasswordInput): Promise<void>;
}

export function createSystemPasswordService(
  runtime: AuthRuntime,
  policy: PasswordPolicy,
): SystemPasswordService {
  const { control, loginControl } = runtime;

  /** 期限内で、持ち主が有効なリンクの持ち主。使用済みにはしない */
  async function findLink(tokenHash: Buffer, now: Date) {
    const [link] = await control
      .select({ loginId: systemAdmins.loginId })
      .from(systemAdminTokens)
      .innerJoin(systemAdmins, eq(systemAdmins.id, systemAdminTokens.systemAdminId))
      .where(and(usableSystemLink(tokenHash, now), isNull(systemAdmins.disabledAt)));
    return link;
  }

  /**
   * system_admins は参照だけなので、行を lock できない。
   * 無効化は同じ transaction で token の行を消すので、token の DELETE で順番が決まる
   */
  async function savePassword(
    ctx: PublicContext,
    tokenHash: Buffer,
    passwordHash: string,
    ipWindow: Date,
  ): Promise<void> {
    const controlCtx = Object.freeze({ ...ctx, control: loginControl });
    await loginControl.transaction(async (tx) => {
      const [used] = await tx
        .delete(systemAdminTokens)
        .where(usableSystemLink(tokenHash, ctx.now))
        .returning({
          systemAdminId: systemAdminTokens.systemAdminId,
          purpose: systemAdminTokens.purpose,
        });
      if (!used) rejectLink(ctx);
      const { systemAdminId, purpose } = used;
      const [admin] = await tx
        .select({ loginId: systemAdmins.loginId, disabledAt: systemAdmins.disabledAt })
        .from(systemAdmins)
        .where(eq(systemAdmins.id, systemAdminId));
      if (!admin || admin.disabledAt !== null) rejectLink(ctx);
      const values = { passwordHash, sessionStamp: randomUUID(), updatedAt: ctx.now };
      await tx
        .insert(systemAdminCredentials)
        .values({ systemAdminId, ...values, createdAt: ctx.now })
        .onConflictDoUpdate({ target: systemAdminCredentials.systemAdminId, set: values });
      await tx.delete(systemSessions).where(eq(systemSessions.systemAdminId, systemAdminId));
      // 失敗を重ねて忘れた人が、すぐにログインできるようにする
      const keys = systemThrottleKeys(admin.loginId, ctx.request.ipAddress);
      await settleSuccess(tx, keys, ipWindow);
      await recordControlAudit(controlCtx, tx, {
        action: 'system_auth.password_set',
        targetId: systemAdminId,
        detail: { purpose },
        actor: 'anonymous',
      });
      await enqueueControl(controlCtx, tx, systemPasswordChangedJob, {
        systemAdminId,
        changedAt: ctx.now.toISOString(),
      });
    });
  }

  async function setWithLink(
    ctx: PublicContext,
    { token, newPassword }: SetSystemPasswordInput,
    ipWindow: Date,
  ): Promise<void> {
    const tokenHash = hashSecretToken(token);
    const link = await findLink(tokenHash, ctx.now);
    if (!link) rejectLink(ctx);
    policy.assertAllowed(newPassword, { loginId: link.loginId });
    // でたらめな token で埋められないように、有効と分かってから枠を使う
    const ticket = runtime.reserveHash();
    let passwordHash: string;
    try {
      passwordHash = await runtime.computeHash(ticket, newPassword);
    } finally {
      ticket.release();
    }
    await savePassword(ctx, tokenHash, passwordHash, ipWindow);
  }

  return {
    async set(ctx, input) {
      // DB を使わずに分かる拒否は、先に行う
      policy.assertAllowed(input.newPassword, {});
      const ip = ipThrottleKey(ctx.request.ipAddress);
      const leave = runtime.enterSource(ctx, ip);
      try {
        const attempt = await runtime.countAttempt(ctx, { ip });
        await setWithLink(ctx, input, attempt.ipWindow);
      } finally {
        leave();
      }
    },
  };
}
