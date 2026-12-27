// ログイン、ログアウト、request ごとの認証(docs/design/auth-and-permissions.md 2〜3 章)
import { randomBytes } from 'node:crypto';
import type { LoginInput, MeOutput } from '@groupware-lab/contract/auth';
import { permissionsOf } from '@groupware-lab/contract/common/permission';
import { and, eq } from 'drizzle-orm';
import { recordAudit } from '../audit/index.ts';
import type { ControlDb } from '../db/control.ts';
import { AppError, type HostCookies } from '../http/index.ts';
import { tenants } from '../tenant/control-schema.ts';
import {
  TenantUnavailableError,
  withUser,
  type PublicContext,
  type TenantConnections,
  type TenantContext,
  type UserContext,
} from '../tenant/index.ts';
import { createHashLimiter, type HashTicket } from './hash-limiter.ts';
import type { AuthLimits } from './limits.ts';
import type { PasswordHasher } from './password-hasher.ts';
import { userCredentials } from './schema/credentials.ts';
import { userRoles } from './schema/roles.ts';
import { users } from './schema.ts';
import {
  createSession,
  deleteExpiredSessions,
  deleteSession,
  deleteSessionCookie,
  findSession,
  readSessionHash,
  setSessionCookie,
  touchSession,
} from './sessions.ts';
import { createSourceGate } from './source-gate.ts';
import {
  countAttempt,
  deleteStaleThrottles,
  settleSuccess,
  throttleKeys,
  type ThrottleKeys,
} from './throttle.ts';

export interface AuthServiceOptions {
  readonly control: ControlDb;
  readonly loginControl: ControlDb;
  readonly connections: TenantConnections;
  readonly limits: AuthLimits;
  readonly hasher: PasswordHasher;
}

export interface AuthService {
  login(ctx: PublicContext, cookies: HostCookies, input: LoginInput): Promise<void>;
  logout(ctx: UserContext, cookies: HostCookies): Promise<void>;
  me(ctx: UserContext): Promise<MeOutput>;
  authenticate(ctx: PublicContext, cookies: HostCookies): Promise<UserContext | undefined>;
}

/** 理由、テナントやユーザーの有無によらず、同じ応答にする */
const invalidCredentials = () => new AppError('invalid_credentials');

/** 停止や作成中は、テナントがないのと同じに扱う */
const isInactive = (error: unknown) =>
  error instanceof TenantUnavailableError &&
  ['suspended', 'provisioning', 'not_found'].includes(error.reason);

export function createAuthService(options: AuthServiceOptions): AuthService {
  const { control, loginControl, connections, limits, hasher } = options;
  const limiter = createHashLimiter(limits.hash);
  const sources = createSourceGate(limits.source);
  // 該当者がいない場合にも同じ計算をするための hash
  const dummy = hasher.hash(randomBytes(32).toString('base64url'));
  // 失敗は、使うときに分かる
  dummy.catch(() => undefined);

  async function findTenantId(code: string): Promise<string | undefined> {
    const [tenant] = await loginControl
      .select({ id: tenants.id })
      .from(tenants)
      .where(and(eq(tenants.code, code), eq(tenants.status, 'active')));
    return tenant?.id;
  }

  async function openTenant(ctx: PublicContext, code: string): Promise<TenantContext | undefined> {
    const tenantId = await findTenantId(code);
    if (tenantId === undefined) return undefined;
    try {
      return await connections.open(tenantId, ctx);
    } catch (error) {
      // 検索の直後に停止した場合
      if (isInactive(error)) return undefined;
      throw error;
    }
  }

  async function verifyInTenant(
    ticket: HashTicket,
    ctx: TenantContext,
    { loginId, password }: LoginInput,
  ) {
    const [user] = await ctx.db
      .select({
        id: users.id,
        disabledAt: users.disabledAt,
        passwordHash: userCredentials.passwordHash,
        sessionStamp: userCredentials.sessionStamp,
      })
      .from(users)
      .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
      .where(eq(users.loginId, loginId));
    // 該当者なし、招待中、無効でも、必ず 1 回だけ同じ計算をする
    const passwordHash = user?.passwordHash ?? (await dummy);
    const matched = await ticket.run(() => hasher.verify(passwordHash, password));
    const stamp = user?.sessionStamp ?? null;
    const session =
      user && matched && user.passwordHash !== null && stamp !== null && user.disabledAt === null
        ? { userId: user.id, sessionStamp: stamp }
        : undefined;
    return { user, session };
  }

  async function recordFailure(
    ctx: TenantContext,
    user: { id: string; disabledAt: Date | null } | undefined,
    blockSeconds: number | null,
  ): Promise<void> {
    const targetId = user?.id ?? null;
    await ctx.db.transaction(async (tx) => {
      await recordAudit(ctx, tx, {
        action: 'auth.login_failed',
        targetId,
        detail: { reason: user?.disabledAt ? 'user_disabled' : 'invalid_credentials' },
        actor: 'anonymous',
      });
      // 制限中の試行は記録しないので、始まりを残す
      if (blockSeconds !== null) {
        await recordAudit(ctx, tx, {
          action: 'auth.login_blocked',
          targetId,
          detail: { seconds: blockSeconds },
          actor: 'anonymous',
        });
      }
    });
  }

  async function startSession(
    ctx: TenantContext,
    cookies: HostCookies,
    user: { userId: string; sessionStamp: string },
    keys: ThrottleKeys,
    ipWindow: Date,
  ): Promise<void> {
    await ctx.db.transaction((tx) =>
      recordAudit(ctx, tx, {
        action: 'auth.login_succeeded',
        targetId: user.userId,
        actor: 'anonymous',
      }),
    );
    const previous = readSessionHash(cookies);
    const token = await loginControl.transaction(async (tx) => {
      // 固定された token を使わないように、前の session を消して作り直す
      if (previous) await deleteSession(tx, previous);
      const created = await createSession(
        tx,
        { tenantId: ctx.tenant.id, ...user },
        ctx.now,
        limits,
      );
      await settleSuccess(tx, keys, ipWindow);
      await deleteExpiredSessions(tx, ctx.now, limits);
      await deleteStaleThrottles(tx, ctx.now, limits);
      return created;
    });
    setSessionCookie(cookies, token, limits);
  }

  async function attemptLogin(
    ctx: PublicContext,
    cookies: HostCookies,
    input: LoginInput,
    keys: ThrottleKeys,
  ): Promise<void> {
    // 混んでいる場合は、回数を数える前に断る
    const ticket = limiter.reserve();
    if (!ticket) throw new AppError('unavailable', { retryAfterSeconds: 5 });
    try {
      const attempt = await countAttempt(loginControl, keys, ctx.now, limits);
      if (attempt.rejected !== null) {
        // ログイン ID の制限は覚えない(接続元の回数で止まる)
        if (attempt.rejected === 'ip') {
          sources.remember(keys.ip, new Date(ctx.now.getTime() + attempt.retryAfterSeconds * 1000));
        }
        if (attempt.ipBlockStarted) ctx.log.warn('login_ip_blocked');
        ctx.log.info('login_rejected', { limit: attempt.rejected });
        throw new AppError('rate_limited', { retryAfterSeconds: attempt.retryAfterSeconds });
      }

      const tenantCtx = await openTenant(ctx, input.tenantCode);
      if (!tenantCtx) {
        const passwordHash = await dummy;
        await ticket.run(() => hasher.verify(passwordHash, input.password));
        ctx.log.info('login_unknown_tenant');
        throw invalidCredentials();
      }
      const { user, session } = await verifyInTenant(ticket, tenantCtx, input);
      // 書き込みが遅くても枠が埋まらないように、計算が終わったら返す
      ticket.release();
      if (!session) {
        await recordFailure(tenantCtx, user, attempt.loginBlockSeconds);
        throw invalidCredentials();
      }
      await startSession(tenantCtx, cookies, session, keys, attempt.ipWindow);
    } finally {
      ticket.release();
    }
  }

  return {
    async login(ctx, cookies, input) {
      const keys = throttleKeys(input, ctx.request.ipAddress);
      const source = sources.enter(keys.ip, ctx.now);
      if (source.retryAfterSeconds !== null) {
        // 覚えた制限は、始まりを記録済みなので出さない
        if (source.busy) ctx.log.info('login_rejected', { limit: 'source' });
        throw new AppError('rate_limited', { retryAfterSeconds: source.retryAfterSeconds });
      }
      try {
        await attemptLogin(ctx, cookies, input, keys);
      } finally {
        source.leave();
      }
    },

    async logout(ctx, cookies) {
      await ctx.db.transaction((tx) =>
        recordAudit(ctx, tx, { action: 'auth.logged_out', targetId: ctx.user.id }),
      );
      const tokenHash = readSessionHash(cookies);
      if (tokenHash) await deleteSession(control, tokenHash);
      deleteSessionCookie(cookies);
    },

    async me(ctx) {
      const [user] = await ctx.db
        .select({ id: users.id, loginId: users.loginId, displayName: users.displayName })
        .from(users)
        .where(eq(users.id, ctx.user.id));
      if (!user) throw new AppError('unauthenticated');
      const { code, name } = ctx.tenant;
      return { user, tenant: { code, name }, permissions: [...ctx.user.permissions] };
    },

    async authenticate(ctx, cookies) {
      const tokenHash = readSessionHash(cookies);
      if (!tokenHash) return undefined;
      const session = await findSession(control, tokenHash, ctx.now, limits);
      if (!session) return undefined;
      // テナントは、session の値だけで決める。停止中は 401 になる error が投げられる
      const tenantCtx = await connections.open(session.tenantId, ctx);
      // ロールは cache せず、毎回読む。変更が次の request から効く
      const rows = await tenantCtx.db
        .select({
          disabledAt: users.disabledAt,
          sessionStamp: userCredentials.sessionStamp,
          role: userRoles.role,
        })
        .from(users)
        .innerJoin(userCredentials, eq(userCredentials.userId, users.id))
        .leftJoin(userRoles, eq(userRoles.userId, users.id))
        .where(eq(users.id, session.userId));
      const [user] = rows;
      if (!user || user.disabledAt !== null || user.sessionStamp !== session.sessionStamp) {
        return undefined;
      }
      await touchSession(control, session, ctx.now, limits);
      const assigned = rows.flatMap(({ role }) => (role === null ? [] : [role]));
      return withUser(tenantCtx, { id: session.userId, permissions: permissionsOf(assigned) });
    },
  };
}
