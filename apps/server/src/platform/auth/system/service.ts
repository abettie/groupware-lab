// システム管理者のログイン、ログアウト、request ごとの認証(docs/design/detail/tenant-admin.md 3 章)
import type { SystemLoginInput, SystemMeOutput } from '@groupware-lab/contract/system-auth';
import { eq } from 'drizzle-orm';
import { recordControlAudit } from '../../audit/index.ts';
import { AppError, type HostCookies } from '../../http/index.ts';
import { withSystemAdmin, type PublicContext, type SystemContext } from '../../tenant/index.ts';
import type { AuthRuntime } from '../runtime.ts';
import {
  deleteSession,
  deleteSessionCookie,
  readSessionHash,
  setSessionCookie,
  touchSession,
} from '../sessions.ts';
import { settleSuccess, systemThrottleKeys, type ThrottleKeys } from '../throttle.ts';
import { systemAdminCredentials, systemAdmins, systemSessions } from './control-schema.ts';
import { createSystemSession, findSystemSession, SYSTEM_COOKIE } from './sessions.ts';

export interface SystemAuthService {
  login(ctx: PublicContext, cookies: HostCookies, input: SystemLoginInput): Promise<void>;
  logout(ctx: SystemContext, cookies: HostCookies): Promise<void>;
  me(ctx: SystemContext): Promise<SystemMeOutput>;
  authenticate(ctx: PublicContext, cookies: HostCookies): Promise<SystemContext | undefined>;
}

export function createSystemAuthService(runtime: AuthRuntime): SystemAuthService {
  const { control, loginControl, limits } = runtime;

  async function findAccount(loginId: string) {
    const [admin] = await loginControl
      .select({
        id: systemAdmins.id,
        disabledAt: systemAdmins.disabledAt,
        passwordHash: systemAdminCredentials.passwordHash,
        sessionStamp: systemAdminCredentials.sessionStamp,
      })
      .from(systemAdmins)
      .leftJoin(systemAdminCredentials, eq(systemAdminCredentials.systemAdminId, systemAdmins.id))
      .where(eq(systemAdmins.loginId, loginId));
    return admin;
  }

  async function recordFailure(
    ctx: PublicContext,
    admin: { id: string; disabledAt: Date | null } | undefined,
    blockSeconds: number | null,
  ): Promise<void> {
    const controlCtx = Object.freeze({ ...ctx, control: loginControl });
    const targetId = admin?.id ?? null;
    await loginControl.transaction(async (tx) => {
      await recordControlAudit(controlCtx, tx, {
        action: 'system_auth.login_failed',
        targetId,
        detail: { reason: admin?.disabledAt ? 'user_disabled' : 'invalid_credentials' },
        actor: 'anonymous',
      });
      if (blockSeconds !== null) {
        await recordControlAudit(controlCtx, tx, {
          action: 'system_auth.login_blocked',
          targetId,
          detail: { seconds: blockSeconds },
          actor: 'anonymous',
        });
      }
    });
    // 運用者への通知に使う。ログイン ID などの値は出さない
    if (blockSeconds !== null) ctx.log.warn('system_login_blocked');
  }

  async function startSession(
    ctx: PublicContext,
    cookies: HostCookies,
    admin: { systemAdminId: string; sessionStamp: string },
    keys: ThrottleKeys,
    ipWindow: Date,
  ): Promise<void> {
    const controlCtx = Object.freeze({ ...ctx, control: loginControl });
    const previous = readSessionHash(cookies, SYSTEM_COOKIE);
    const token = await loginControl.transaction(async (tx) => {
      await recordControlAudit(controlCtx, tx, {
        action: 'system_auth.login_succeeded',
        targetId: admin.systemAdminId,
        actor: 'anonymous',
      });
      // 固定された token を使わないように、前の session を消して作り直す
      if (previous) await deleteSession(tx, previous, systemSessions);
      const created = await createSystemSession(tx, admin, ctx.now, limits.systemSession);
      await settleSuccess(tx, keys, ipWindow);
      return created;
    });
    setSessionCookie(cookies, token, limits.systemSession, SYSTEM_COOKIE);
  }

  async function attemptLogin(
    ctx: PublicContext,
    cookies: HostCookies,
    { loginId, password }: SystemLoginInput,
    keys: ThrottleKeys,
  ): Promise<void> {
    // 混んでいる場合は、回数を数える前に断る
    const ticket = runtime.reserveHash();
    try {
      const attempt = await runtime.countAttempt(ctx, keys);
      const admin = await findAccount(loginId);
      const matched = await runtime.verifyPassword(ticket, admin?.passwordHash, password);
      // 書き込みが遅くても枠が埋まらないように、計算が終わったら返す
      ticket.release();
      const stamp = admin?.sessionStamp ?? null;
      if (!admin || !matched || stamp === null || admin.disabledAt !== null) {
        await recordFailure(ctx, admin, attempt.loginBlockSeconds);
        throw new AppError('invalid_credentials');
      }
      const session = { systemAdminId: admin.id, sessionStamp: stamp };
      await startSession(ctx, cookies, session, keys, attempt.ipWindow);
    } finally {
      ticket.release();
    }
  }

  return {
    async login(ctx, cookies, input) {
      const keys = systemThrottleKeys(input.loginId, ctx.request.ipAddress);
      const leave = runtime.enterSource(ctx, keys.ip);
      try {
        await attemptLogin(ctx, cookies, input, keys);
      } finally {
        leave();
      }
    },

    async logout(ctx, cookies) {
      const tokenHash = readSessionHash(cookies, SYSTEM_COOKIE);
      await ctx.control.transaction(async (tx) => {
        await recordControlAudit(ctx, tx, {
          action: 'system_auth.logged_out',
          targetId: ctx.systemAdmin.id,
        });
        if (tokenHash) await deleteSession(tx, tokenHash, systemSessions);
      });
      deleteSessionCookie(cookies, SYSTEM_COOKIE);
    },

    async me(ctx) {
      const [admin] = await ctx.control
        .select({ loginId: systemAdmins.loginId })
        .from(systemAdmins)
        .where(eq(systemAdmins.id, ctx.systemAdmin.id));
      if (!admin) throw new AppError('unauthenticated');
      return admin;
    },

    async authenticate(ctx, cookies) {
      const tokenHash = readSessionHash(cookies, SYSTEM_COOKIE);
      if (!tokenHash) return undefined;
      const session = await findSystemSession(control, tokenHash, ctx.now, limits.systemSession);
      if (!session) return undefined;
      const [admin] = await control
        .select({
          disabledAt: systemAdmins.disabledAt,
          sessionStamp: systemAdminCredentials.sessionStamp,
        })
        .from(systemAdmins)
        .innerJoin(
          systemAdminCredentials,
          eq(systemAdminCredentials.systemAdminId, systemAdmins.id),
        )
        .where(eq(systemAdmins.id, session.systemAdminId));
      if (!admin || admin.disabledAt !== null || admin.sessionStamp !== session.sessionStamp) {
        return undefined;
      }
      await touchSession(control, systemSessions, session, ctx.now, limits.systemSession);
      return withSystemAdmin(ctx, control, { id: session.systemAdminId });
    },
  };
}
