// ログインとパスワードの処理が共有する部品。process に 1 つだけ作る(hash の枠を分けない)
import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { ControlDb } from '../db/control.ts';
import { AppError } from '../http/index.ts';
import { tenants } from '../tenant/control-schema.ts';
import {
  TenantUnavailableError,
  type PublicContext,
  type TenantConnections,
  type TenantContext,
} from '../tenant/index.ts';
import { createHashLimiter, type HashTicket } from './hash-limiter.ts';
import type { AuthLimits } from './limits.ts';
import type { PasswordHasher } from './password-hasher.ts';
import { createSourceGate } from './source-gate.ts';
import { countAttempt, type Attempt, type AttemptKeys } from './throttle.ts';

export interface AuthRuntimeOptions {
  readonly control: ControlDb;
  readonly loginControl: ControlDb;
  readonly connections: TenantConnections;
  readonly limits: AuthLimits;
  readonly hasher: PasswordHasher;
}

export interface AuthRuntime extends AuthRuntimeOptions {
  /** 利用中のテナントでなければ undefined */
  readonly openTenant: (ctx: PublicContext, code: string) => Promise<TenantContext | undefined>;
  /** 接続元ごとの、同時の件数の枠を取る。終わったら、返した関数を呼ぶ */
  readonly enterSource: (ctx: PublicContext, key: Buffer) => () => void;
  /** DB で分かった接続元の制限を覚える。期限までは enterSource が DB に触れずに断る */
  readonly rememberSource: (ctx: PublicContext, key: Buffer, retryAfterSeconds: number) => void;
  /** hash の計算の枠を予約する。満杯なら 503 */
  readonly reserveHash: () => HashTicket;
  /** 枠を使って hash を計算し、枠を返す */
  readonly computeHash: (ticket: HashTicket, password: string) => Promise<string>;
  /** 必ず 1 回だけ検証する。hash がない(該当者がいないなど)場合は、見せかけの値と比べる */
  readonly verifyPassword: (
    ticket: HashTicket,
    passwordHash: string | null | undefined,
    password: string,
  ) => Promise<boolean>;
  /** ログインと同じ回数に数える。制限中なら 429 */
  readonly countAttempt: (
    ctx: PublicContext,
    keys: AttemptKeys,
  ) => Promise<Attempt & { rejected: null }>;
}

/** 停止や作成中は、テナントがないのと同じに扱う */
const isInactive = (error: unknown) =>
  error instanceof TenantUnavailableError &&
  ['suspended', 'provisioning', 'not_found'].includes(error.reason);

export function createAuthRuntime(options: AuthRuntimeOptions): AuthRuntime {
  const { loginControl, connections, limits, hasher } = options;
  // 該当者がいない場合にも同じ計算をするための hash
  const dummy = hasher.hash(randomBytes(32).toString('base64url'));
  // 失敗は、使うときに分かる
  dummy.catch(() => undefined);
  const limiter = createHashLimiter(limits.hash);
  const sources = createSourceGate(limits.source);
  const rememberSource: AuthRuntime['rememberSource'] = (ctx, key, retryAfterSeconds) => {
    sources.remember(key, new Date(ctx.now.getTime() + retryAfterSeconds * 1000));
  };

  return {
    ...options,

    async openTenant(ctx, code) {
      const [tenant] = await loginControl
        .select({ id: tenants.id })
        .from(tenants)
        .where(and(eq(tenants.code, code), eq(tenants.status, 'active')));
      if (!tenant) return undefined;
      try {
        return await connections.open(tenant.id, ctx);
      } catch (error) {
        // 検索の直後に停止した場合
        if (isInactive(error)) return undefined;
        throw error;
      }
    },

    enterSource(ctx, key) {
      const source = sources.enter(key, ctx.now);
      if (source.retryAfterSeconds !== null) {
        // 覚えた制限は、始まりを記録済みなので出さない
        if (source.busy) ctx.log.info('login_rejected', { limit: 'source' });
        throw new AppError('rate_limited', { retryAfterSeconds: source.retryAfterSeconds });
      }
      return () => {
        source.leave();
      };
    },

    rememberSource,

    reserveHash() {
      const ticket = limiter.reserve();
      if (!ticket) throw new AppError('unavailable', { retryAfterSeconds: 5 });
      return ticket;
    },

    async computeHash(ticket, password) {
      const passwordHash = await ticket.run(() => hasher.hash(password));
      // 書き込みが遅くても枠が埋まらないように、計算が終わったら返す
      ticket.release();
      return passwordHash;
    },

    async verifyPassword(ticket, passwordHash, password) {
      const target = passwordHash ?? (await dummy);
      return ticket.run(() => hasher.verify(target, password));
    },

    async countAttempt(ctx, keys) {
      const attempt = await countAttempt(loginControl, keys, ctx.now, limits);
      if (attempt.rejected === null) return attempt;
      // ログイン ID の制限は覚えない(接続元の回数で止まる)
      if (attempt.rejected === 'ip') {
        rememberSource(ctx, keys.ip, attempt.retryAfterSeconds);
      }
      if (attempt.ipBlockStarted) ctx.log.warn('login_ip_blocked');
      ctx.log.info('login_rejected', { limit: attempt.rejected });
      throw new AppError('rate_limited', { retryAfterSeconds: attempt.retryAfterSeconds });
    },
  };
}
