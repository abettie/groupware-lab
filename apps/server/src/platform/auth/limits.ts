// 認証の値の既定値。テストは一部を上書きする
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface FixedWindow {
  readonly maxAttempts: number;
  readonly windowMs: number;
}

export interface SessionLimits {
  /** 最長の期限 */
  readonly maxAgeMs: number;
  /** 操作がない場合の期限 */
  readonly idleMs: number;
  /** last_seen_at を更新する間隔 */
  readonly touchIntervalMs: number;
  /** 1 人が持てる数。超えたら古いものから消す */
  readonly maxPerUser: number;
}

export interface AuthLimits {
  readonly session: SessionLimits;
  readonly systemSession: SessionLimits;
  /** テナントコードとログイン ID の組。システム管理者はログイン ID だけ */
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
  /** 接続元ごとの、process 内の制限 */
  readonly source: {
    /** 処理中のログインの数 */
    readonly maxConcurrent: number;
    /** 覚えておく、制限中の接続元の数 */
    readonly maxRemembered: number;
  };
  /** process ごとの hash の計算。0.25 vCPU の測定で決めた値(docs/design/detail/auth.md 5 章) */
  readonly hash: {
    readonly concurrency: number;
    readonly maxWaiting: number;
  };
  /** パスワードの再設定の申請。期間は、最初の申請から数える固定の長さ */
  readonly passwordReset: {
    readonly ip: FixedWindow;
    readonly loginId: FixedWindow;
    /** 該当者の有無などで変わる処理の時間を隠すために、応答を待たせる最低の時間 */
    readonly minResponseMs: number;
  };
  /** 1 回のログインで消す、期限切れの行の数 */
  readonly cleanupBatch: number;
}

export const defaultAuthLimits: AuthLimits = {
  session: { maxAgeMs: 7 * DAY, idleMs: DAY, touchIntervalMs: 5 * MINUTE, maxPerUser: 20 },
  systemSession: {
    maxAgeMs: 8 * HOUR,
    idleMs: 30 * MINUTE,
    touchIntervalMs: MINUTE,
    maxPerUser: 5,
  },
  loginId: { threshold: 5, baseBlockMs: MINUTE, maxBlockMs: 15 * MINUTE, resetMs: DAY },
  ip: { maxAttempts: 100, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE },
  source: { maxConcurrent: 8, maxRemembered: 10_000 },
  hash: { concurrency: 2, maxWaiting: 20 },
  passwordReset: {
    ip: { maxAttempts: 20, windowMs: HOUR },
    loginId: { maxAttempts: 3, windowMs: HOUR },
    minResponseMs: 500,
  },
  cleanupBatch: 100,
};
