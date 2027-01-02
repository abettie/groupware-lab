// パスワードの再設定の申請、設定、変更(docs/design/auth-and-permissions.md 3 章)
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  ChangePasswordInput,
  RequestPasswordResetInput,
  SetPasswordInput,
} from '@groupware-lab/contract/password';
import { and, eq, sql } from 'drizzle-orm';
import { recordAudit } from '../audit/index.ts';
import type { TenantTx } from '../db/index.ts';
import { AppError, type HostCookies } from '../http/index.ts';
import { enqueue } from '../jobs/index.ts';
import { describeError } from '../log/describe-error.ts';
import type { PublicContext, TenantContext, UserContext } from '../tenant/index.ts';
import { passwordChangedJob, passwordResetJob } from './job-types.ts';
import { consumePasswordLink, findPasswordLink, revokePasswordLinks } from './password-links.ts';
import type { PasswordPolicy } from './password-policy.ts';
import type { AuthRuntime } from './runtime.ts';
import { userCredentials } from './schema/credentials.ts';
import { users } from './schema.ts';
import { hashSecretToken } from './secret-token.ts';
import { createSession, deleteUserSessions, setSessionCookie } from './sessions.ts';
import {
  countResetRequest,
  ipThrottleKey,
  resetThrottleKeys,
  settleSuccess,
  throttleKeys,
  type ThrottleKeys,
} from './throttle.ts';

export interface PasswordService {
  requestReset(ctx: PublicContext, input: RequestPasswordResetInput): Promise<void>;
  set(ctx: PublicContext, input: SetPasswordInput): Promise<void>;
  change(ctx: UserContext, cookies: HostCookies, input: ChangePasswordInput): Promise<void>;
}

/** user の行を lock して、有効かを確かめ直す。リンクと hash の変更は、この後に行う */
async function lockActiveUser(tx: TenantTx, userId: string): Promise<boolean> {
  const [user] = await tx
    .select({ disabledAt: users.disabledAt })
    .from(users)
    .where(eq(users.id, userId))
    .for('no key update');
  return user?.disabledAt === null;
}

const notifyChanged = (ctx: TenantContext, tx: TenantTx, userId: string) =>
  enqueue(ctx, tx, passwordChangedJob, { userId, changedAt: ctx.now.toISOString() });

export function rejectLink(ctx: PublicContext): never {
  // 理由は返さず、記録もしない
  ctx.log.info('password_link_rejected');
  throw new AppError('password_link_invalid');
}

export function createPasswordService(
  runtime: AuthRuntime,
  policy: PasswordPolicy,
): PasswordService {
  const { loginControl, limits, hasher, openTenant, computeHash } = runtime;

  /** 該当者は調べない。応答の時間から、ユーザーの有無が分からないようにする */
  async function registerResetRequest(
    ctx: PublicContext,
    { tenantCode, loginId }: RequestPasswordResetInput,
  ): Promise<void> {
    const tenantCtx = await openTenant(ctx, tenantCode);
    if (!tenantCtx) {
      ctx.log.info('password_reset_unknown_tenant');
      return;
    }
    await tenantCtx.db.transaction(async (tx) => {
      await recordAudit(tenantCtx, tx, {
        action: 'auth.password_reset_requested',
        targetId: null,
        actor: 'anonymous',
      });
      await enqueue(tenantCtx, tx, passwordResetJob, { loginId });
    });
  }

  async function savePassword(
    ctx: TenantContext,
    userId: string,
    tokenHash: Buffer,
    passwordHash: string,
  ): Promise<void> {
    await ctx.db.transaction(async (tx) => {
      if (!(await lockActiveUser(tx, userId))) rejectLink(ctx);
      const used = await consumePasswordLink(tx, tokenHash, ctx.now);
      if (!used) rejectLink(ctx);
      await revokePasswordLinks(tx, userId);
      // credentials を変える処理は users の行を先に lock するので、この後に行は増えない
      const [existing] = await tx
        .select({ userId: userCredentials.userId })
        .from(userCredentials)
        .where(eq(userCredentials.userId, userId));
      // 招待中に読んだ version で宛先を直そうとした管理者に、設定があったことを気づかせる
      if (!existing) {
        await tx
          .update(users)
          .set({ version: sql`${users.version} + 1`, updatedAt: ctx.now })
          .where(eq(users.id, userId));
      }
      const values = { passwordHash, sessionStamp: randomUUID(), updatedAt: ctx.now };
      await tx
        .insert(userCredentials)
        .values({ userId, ...values, createdAt: ctx.now })
        .onConflictDoUpdate({ target: userCredentials.userId, set: values });
      await recordAudit(ctx, tx, {
        action: 'auth.password_set',
        targetId: userId,
        detail: { purpose: used.purpose },
        actor: 'anonymous',
      });
      await notifyChanged(ctx, tx, userId);
    });
  }

  /** 設定は済んでいるので、失敗しても成功にする。古い session は stamp で無効になっている */
  async function cleanUpAfterSet(
    ctx: TenantContext,
    userId: string,
    keys: ThrottleKeys,
    ipWindow: Date,
  ): Promise<void> {
    try {
      await loginControl.transaction(async (tx) => {
        await deleteUserSessions(tx, ctx.tenant.id, userId);
        // 失敗を重ねて忘れた人が、すぐにログインできるようにする
        await settleSuccess(tx, keys, ipWindow);
      });
    } catch (error) {
      const { name, code } = describeError(error);
      ctx.log.warn('password_set_cleanup_failed', { errorName: name, errorCode: code ?? null });
    }
  }

  async function setWithLink(
    ctx: PublicContext,
    { tenantCode, token, newPassword }: SetPasswordInput,
    ipWindow: Date,
  ): Promise<void> {
    const tenantCtx = await openTenant(ctx, tenantCode);
    if (!tenantCtx) rejectLink(ctx);
    const tokenHash = hashSecretToken(token);
    const link = await findPasswordLink(tenantCtx, tokenHash);
    if (!link) rejectLink(ctx);
    const { userId, loginId } = link;
    policy.assertAllowed(newPassword, { tenantCode, loginId });
    // でたらめな token で埋められないように、有効と分かってから枠を使う
    const ticket = runtime.reserveHash();
    let passwordHash: string;
    try {
      passwordHash = await computeHash(ticket, newPassword);
    } finally {
      ticket.release();
    }
    await savePassword(tenantCtx, userId, tokenHash, passwordHash);
    const keys = throttleKeys({ tenantCode, loginId }, ctx.request.ipAddress);
    await cleanUpAfterSet(tenantCtx, userId, keys, ipWindow);
  }

  async function findCredential(ctx: UserContext) {
    const [user] = await ctx.db
      .select({
        loginId: users.loginId,
        passwordHash: userCredentials.passwordHash,
        sessionStamp: userCredentials.sessionStamp,
      })
      .from(users)
      .innerJoin(userCredentials, eq(userCredentials.userId, users.id))
      .where(eq(users.id, ctx.user.id));
    if (!user) throw new AppError('unauthenticated');
    return user;
  }

  async function recordChangeFailure(ctx: UserContext, blockSeconds: number | null): Promise<void> {
    await ctx.db.transaction(async (tx) => {
      const targetId = ctx.user.id;
      await recordAudit(ctx, tx, { action: 'auth.password_change_failed', targetId });
      if (blockSeconds !== null) {
        await recordAudit(ctx, tx, {
          action: 'auth.login_blocked',
          targetId,
          detail: { seconds: blockSeconds },
        });
      }
    });
  }

  /** 検証で読んだ stamp のままの場合だけ変える。先に終わった変更があれば unauthenticated */
  async function replacePassword(
    ctx: UserContext,
    previousStamp: string,
    passwordHash: string,
  ): Promise<string> {
    const userId = ctx.user.id;
    const sessionStamp = randomUUID();
    await ctx.db.transaction(async (tx) => {
      if (!(await lockActiveUser(tx, userId))) throw new AppError('unauthenticated');
      await revokePasswordLinks(tx, userId);
      const updated = await tx
        .update(userCredentials)
        .set({ passwordHash, sessionStamp, updatedAt: ctx.now })
        .where(
          and(eq(userCredentials.userId, userId), eq(userCredentials.sessionStamp, previousStamp)),
        )
        .returning({ userId: userCredentials.userId });
      if (updated.length === 0) throw new AppError('unauthenticated');
      await recordAudit(ctx, tx, { action: 'auth.password_changed', targetId: userId });
      await notifyChanged(ctx, tx, userId);
    });
    return sessionStamp;
  }

  async function attemptChange(
    ctx: UserContext,
    cookies: HostCookies,
    { currentPassword, newPassword }: ChangePasswordInput,
    user: Awaited<ReturnType<typeof findCredential>>,
    keys: ThrottleKeys,
  ): Promise<void> {
    const ticket = runtime.reserveHash();
    try {
      const attempt = await runtime.countAttempt(ctx, keys);
      const matched = await ticket.run(() => hasher.verify(user.passwordHash, currentPassword));
      if (!matched) {
        ticket.release();
        await recordChangeFailure(ctx, attempt.loginBlockSeconds);
        throw new AppError('current_password_incorrect');
      }
      const passwordHash = await computeHash(ticket, newPassword);
      const sessionStamp = await replacePassword(ctx, user.sessionStamp, passwordHash);
      const session = { tenantId: ctx.tenant.id, userId: ctx.user.id, sessionStamp };
      // ほかの端末はログアウトし、この端末には新しい session を作る
      const token = await loginControl.transaction(async (tx) => {
        await deleteUserSessions(tx, session.tenantId, session.userId);
        const created = await createSession(tx, session, ctx.now, limits);
        await settleSuccess(tx, keys, attempt.ipWindow);
        return created;
      });
      setSessionCookie(cookies, token, limits.session);
    } finally {
      ticket.release();
    }
  }

  return {
    async requestReset(ctx, input) {
      const keys = resetThrottleKeys(input, ctx.request.ipAddress);
      const leave = runtime.enterSource(ctx, keys.ip);
      try {
        const count = await countResetRequest(loginControl, keys, ctx.now, limits.passwordReset);
        if (count.rejected !== null) {
          // ログイン ID の組の制限は覚えない(login と同じ)
          if (count.rejected === 'ip') {
            runtime.rememberSource(ctx, keys.ip, count.retryAfterSeconds);
          }
          ctx.log.info('password_reset_rejected', { limit: count.rejected });
          throw new AppError('rate_limited', { retryAfterSeconds: count.retryAfterSeconds });
        }
        const startedAt = performance.now();
        try {
          await registerResetRequest(ctx, input);
        } finally {
          // テナントの有無などで変わる時間を隠す。失敗した場合も同じだけ待つ
          const rest = limits.passwordReset.minResponseMs - (performance.now() - startedAt);
          if (rest > 0) await sleep(rest);
        }
      } finally {
        leave();
      }
    },

    async set(ctx, input) {
      // DB を使わずに分かる拒否は、先に行う
      policy.assertAllowed(input.newPassword, { tenantCode: input.tenantCode });
      const ip = ipThrottleKey(ctx.request.ipAddress);
      const leave = runtime.enterSource(ctx, ip);
      try {
        const attempt = await runtime.countAttempt(ctx, { ip });
        await setWithLink(ctx, input, attempt.ipWindow);
      } finally {
        leave();
      }
    },

    async change(ctx, cookies, input) {
      const user = await findCredential(ctx);
      const account = { tenantCode: ctx.tenant.code, loginId: user.loginId };
      // 規則の拒否は、回数に数えない
      policy.assertAllowed(input.newPassword, account);
      const keys = throttleKeys(account, ctx.request.ipAddress);
      const leave = runtime.enterSource(ctx, keys.ip);
      try {
        await attemptChange(ctx, cookies, input, user, keys);
      } finally {
        leave();
      }
    },
  };
}
