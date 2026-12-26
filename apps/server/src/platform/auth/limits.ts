// 認証の値の既定値。テストは一部を上書きする
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface AuthLimits {
  readonly session: {
    /** 最長の期限 */
    readonly maxAgeMs: number;
    /** 操作がない場合の期限 */
    readonly idleMs: number;
    /** last_seen_at を更新する間隔 */
    readonly touchIntervalMs: number;
  };
  /** テナントコードとログイン ID の組 */
  readonly loginId: {
    /** この回数の試行から、次を受け付けない時間を置く */
    readonly threshold: number;
    readonly baseBlockMs: number;
    readonly maxBlockMs: number;
    /** 数え直すまでの時間 */
    readonly resetMs: number;
  };
  /** 接続元 */
  readonly ip: {
    readonly maxAttempts: number;
    readonly windowMs: number;
    readonly blockMs: number;
  };
  /** process ごとの hash の計算。0.25 vCPU の測定で決めた値(docs/design/detail/auth.md 5 章) */
  readonly hash: {
    readonly concurrency: number;
    readonly maxWaiting: number;
  };
  /** 1 回のログインで消す、期限切れの行の数 */
  readonly cleanupBatch: number;
}

export const defaultAuthLimits: AuthLimits = {
  session: { maxAgeMs: 7 * DAY, idleMs: DAY, touchIntervalMs: 5 * MINUTE },
  loginId: { threshold: 5, baseBlockMs: MINUTE, maxBlockMs: 15 * MINUTE, resetMs: DAY },
  ip: { maxAttempts: 100, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE },
  hash: { concurrency: 2, maxWaiting: 20 },
  cleanupBatch: 100,
};
