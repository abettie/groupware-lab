// ログインの回数の制限。検証の前に数え、制限中の試行では回数も期限も延ばさない
import { createHash } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { ControlDb, ControlTx } from '../db/control.ts';
import { authThrottles } from './control-schema.ts';
import type { AuthLimits, FixedWindow } from './limits.ts';

export interface ThrottleState {
  readonly attemptCount: number;
  readonly windowStartedAt: Date;
  readonly blockedUntil: Date | null;
}

export interface Count {
  /** 保存する値。制限中の試行は、渡した値のまま */
  readonly state: ThrottleState;
  /** この試行を拒否する場合の、残りの時間 */
  readonly rejectedForMs: number | null;
  /** この試行で始まる制限の時間 */
  readonly startedBlockMs: number | null;
}

const remainingBlock = ({ blockedUntil }: ThrottleState, now: Date) =>
  blockedUntil && blockedUntil > now ? blockedUntil.getTime() - now.getTime() : null;

const after = (now: Date, ms: number) => new Date(now.getTime() + ms);

/** 数える期間が過ぎていれば、0 から始める */
function current(state: ThrottleState, now: Date, periodMs: number): ThrottleState {
  return now.getTime() - state.windowStartedAt.getTime() >= periodMs
    ? { attemptCount: 0, windowStartedAt: now, blockedUntil: null }
    : state;
}

/** ログイン ID の組。threshold 回目からは、その試行は検証して、次を受け付けない時間を置く */
export function countLoginId(
  state: ThrottleState,
  now: Date,
  limits: AuthLimits['loginId'],
): Count {
  const rejectedForMs = remainingBlock(state, now);
  if (rejectedForMs !== null) return { state, rejectedForMs, startedBlockMs: null };
  const { windowStartedAt, attemptCount } = current(state, now, limits.resetMs);
  const count = attemptCount + 1;
  const blockMs =
    count >= limits.threshold
      ? Math.min(limits.baseBlockMs * 2 ** (count - limits.threshold), limits.maxBlockMs)
      : null;
  return {
    state: {
      attemptCount: count,
      windowStartedAt,
      blockedUntil: blockMs === null ? null : after(now, blockMs),
    },
    rejectedForMs: null,
    startedBlockMs: blockMs,
  };
}

/** 接続元。期間の中の maxAttempts 回を超えた試行は拒否する */
export function countIp(state: ThrottleState, now: Date, limits: AuthLimits['ip']): Count {
  const rejectedForMs = remainingBlock(state, now);
  if (rejectedForMs !== null) return { state, rejectedForMs, startedBlockMs: null };
  // 制限が終わった後は、数え直す
  const base = current(state, now, state.blockedUntil ? 0 : limits.windowMs);
  const count = base.attemptCount + 1;
  const over = count > limits.maxAttempts;
  return {
    state: {
      attemptCount: count,
      windowStartedAt: base.windowStartedAt,
      blockedUntil: over ? after(now, limits.blockMs) : null,
    },
    rejectedForMs: over ? limits.blockMs : null,
    startedBlockMs: over ? limits.blockMs : null,
  };
}

/** 固定の期間の中の回数。超えた試行は、状態を変えずに拒否する */
export function countFixedWindow(state: ThrottleState, now: Date, limits: FixedWindow): Count {
  const base = current(state, now, limits.windowMs);
  if (base.attemptCount >= limits.maxAttempts) {
    const rejectedForMs = base.windowStartedAt.getTime() + limits.windowMs - now.getTime();
    return { state, rejectedForMs, startedBlockMs: null };
  }
  return {
    state: { ...base, attemptCount: base.attemptCount + 1 },
    rejectedForMs: null,
    startedBlockMs: null,
  };
}

/** IPv6 は、1 つの利用者が /64 を持てるので、まとめて数える */
export function ipBucket(ipAddress: string | null): string {
  if (ipAddress === null) return 'unknown';
  if (!isIPv6(ipAddress)) return ipAddress;
  // URL は、省略していない部分を 16 進の形にそろえる
  const [head = '', tail] = new URL(`http://[${ipAddress}]`).hostname.slice(1, -1).split('::');
  const left = head.split(':').filter(Boolean);
  const right = tail?.split(':').filter(Boolean) ?? [];
  const zeros = Array<string>(8 - left.length - right.length).fill('0');
  return `${[...left, ...zeros, ...right].slice(0, 4).join(':')}::/64`;
}

const keyOf = (
  kind: 'login_id' | 'system_login_id' | 'ip' | 'reset_login_id' | 'reset_ip',
  value: string,
) => createHash('sha256').update(`${kind}\0${value}`).digest();

export interface ThrottleKeys {
  readonly loginId: Buffer;
  readonly ip: Buffer;
}

/** ID の組が分からない試行(パスワードの設定)は、接続元だけを数える */
export type AttemptKeys = Pick<ThrottleKeys, 'ip'> & Partial<ThrottleKeys>;

export const ipThrottleKey = (ipAddress: string | null): Buffer => keyOf('ip', ipBucket(ipAddress));

export function throttleKeys(
  { tenantCode, loginId }: { tenantCode: string; loginId: string },
  ipAddress: string | null,
): ThrottleKeys {
  return {
    loginId: keyOf('login_id', `${tenantCode}\0${loginId}`),
    ip: ipThrottleKey(ipAddress),
  };
}

/** 接続元はテナントのログインと同じ回数に数え、ログイン ID は別に数える */
export function systemThrottleKeys(loginId: string, ipAddress: string | null): ThrottleKeys {
  return { loginId: keyOf('system_login_id', loginId), ip: ipThrottleKey(ipAddress) };
}

/** 再設定の申請は、ログインと別に数える */
export function resetThrottleKeys(
  { tenantCode, loginId }: { tenantCode: string; loginId: string },
  ipAddress: string | null,
): ThrottleKeys {
  return {
    loginId: keyOf('reset_login_id', `${tenantCode}\0${loginId}`),
    ip: keyOf('reset_ip', ipBucket(ipAddress)),
  };
}

/** 行がなければ作って、lock する */
async function lockRow(tx: ControlTx, keyHash: Buffer, now: Date): Promise<ThrottleState> {
  // ほかの処理が行を消した直後は、もう一度作る
  for (let attempt = 0; attempt < 5; attempt++) {
    await tx
      .insert(authThrottles)
      .values({ keyHash, attemptCount: 0, windowStartedAt: now, createdAt: now })
      .onConflictDoNothing();
    const [row] = await tx
      .select()
      .from(authThrottles)
      .where(eq(authThrottles.keyHash, keyHash))
      .for('update');
    if (row) return row;
  }
  throw new Error('回数の行を lock できません');
}

async function save(tx: ControlTx, keyHash: Buffer, previous: ThrottleState, count: Count) {
  if (count.state === previous) return;
  const { attemptCount, windowStartedAt, blockedUntil } = count.state;
  await tx
    .update(authThrottles)
    .set({ attemptCount, windowStartedAt, blockedUntil })
    .where(eq(authThrottles.keyHash, keyHash));
}

export type Attempt =
  | {
      readonly rejected: 'ip' | 'login_id';
      readonly retryAfterSeconds: number;
      readonly ipBlockStarted: boolean;
    }
  | {
      readonly rejected: null;
      /** 成功したときに、1 回分を戻す期間 */
      readonly ipWindow: Date;
      readonly loginBlockSeconds: number | null;
    };

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

/** 試行を数える。拒否する場合も commit する */
export function countAttempt(
  control: ControlDb,
  keys: AttemptKeys,
  now: Date,
  limits: AuthLimits,
): Promise<Attempt> {
  // 常に ip、login_id の順に lock して、deadlock を避ける
  return control.transaction(async (tx): Promise<Attempt> => {
    const ipState = await lockRow(tx, keys.ip, now);
    const ip = countIp(ipState, now, limits.ip);
    await save(tx, keys.ip, ipState, ip);
    // 接続元の制限中は、ログイン ID の回数を数えない(他人を締め出し続けられないように)
    if (ip.rejectedForMs !== null) {
      return {
        rejected: 'ip',
        retryAfterSeconds: seconds(ip.rejectedForMs),
        ipBlockStarted: ip.startedBlockMs !== null,
      };
    }
    const ipWindow = ip.state.windowStartedAt;
    if (!keys.loginId) return { rejected: null, ipWindow, loginBlockSeconds: null };
    const loginState = await lockRow(tx, keys.loginId, now);
    const login = countLoginId(loginState, now, limits.loginId);
    await save(tx, keys.loginId, loginState, login);
    if (login.rejectedForMs !== null) {
      return {
        rejected: 'login_id',
        retryAfterSeconds: seconds(login.rejectedForMs),
        ipBlockStarted: false,
      };
    }
    return {
      rejected: null,
      ipWindow,
      loginBlockSeconds: login.startedBlockMs === null ? null : seconds(login.startedBlockMs),
    };
  });
}

/** 再設定の申請を数える。拒否する場合は、残りの秒数を返す */
export function countResetRequest(
  control: ControlDb,
  keys: ThrottleKeys,
  now: Date,
  limits: AuthLimits['passwordReset'],
): Promise<{ rejected: 'ip' | 'login_id'; retryAfterSeconds: number } | { rejected: null }> {
  return control.transaction(async (tx) => {
    // lock の順は ip、login_id。接続元を超えた場合は、ID の組を数えない
    const targets = [
      ['ip', keys.ip, limits.ip],
      ['login_id', keys.loginId, limits.loginId],
    ] as const;
    for (const [kind, key, window] of targets) {
      const state = await lockRow(tx, key, now);
      const count = countFixedWindow(state, now, window);
      await save(tx, key, state, count);
      if (count.rejectedForMs !== null) {
        return { rejected: kind, retryAfterSeconds: seconds(count.rejectedForMs) };
      }
    }
    return { rejected: null };
  });
}

/**
 * ログインに成功した試行を戻す。接続元は 1 回分だけ戻す
 * (すべて消すと、自分のアカウントでのログインで、制限を避けられる)
 */
export async function settleSuccess(
  tx: ControlTx,
  keys: AttemptKeys,
  ipWindow: Date,
): Promise<void> {
  // lock の順は countAttempt と同じ
  await tx
    .update(authThrottles)
    .set({ attemptCount: sql`${authThrottles.attemptCount} - 1` })
    .where(
      and(
        eq(authThrottles.keyHash, keys.ip),
        eq(authThrottles.windowStartedAt, ipWindow),
        gt(authThrottles.attemptCount, 0),
      ),
    );
  if (keys.loginId) {
    await tx.delete(authThrottles).where(eq(authThrottles.keyHash, keys.loginId));
  }
}

/** 数え直しになる古い行を消す。ほかの処理が使っている行は飛ばす */
export async function deleteStaleThrottles(
  tx: ControlTx,
  now: Date,
  { loginId, cleanupBatch }: AuthLimits,
): Promise<number> {
  const stale = await tx
    .select({ keyHash: authThrottles.keyHash })
    .from(authThrottles)
    .where(
      and(
        lte(authThrottles.windowStartedAt, after(now, -loginId.resetMs)),
        or(isNull(authThrottles.blockedUntil), lte(authThrottles.blockedUntil, now)),
      ),
    )
    .limit(cleanupBatch)
    .for('update', { skipLocked: true });
  if (stale.length === 0) return 0;
  await tx.delete(authThrottles).where(
    inArray(
      authThrottles.keyHash,
      stale.map((row) => row.keyHash),
    ),
  );
  return stale.length;
}
