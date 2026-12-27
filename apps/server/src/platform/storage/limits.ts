// ファイルの期間と上限(docs/design/detail/file-storage.md)
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const storageLimits = {
  /** 削除してから、実体を消すまで */
  deletedRetentionMs: 30 * DAY,
  /** 添付しないまま残せる時間。送信の回数もこの期間で数える */
  unattachedTtlMs: DAY,
  /** 1 人が期間内に始められて、まだ添付していない送信の数 */
  maxUnattachedUploads: 100,
  /** 同じ期間に始めて、まだ添付していない送信の大きさの合計(取り消したものを含む) */
  maxUnattachedBytes: 20 * 1024 ** 3,
  /** テナントのファイルの合計。送信中の申告サイズと、削除待ちの分も含む */
  tenantMaxBytes: 2.5 * 1024 ** 4,
  purgeBatch: 100,
  purgeConcurrency: 5,
  /** 掃除の 1 回の実行で処理する batch の数。残りは次の回が消す */
  purgeMaxBatches: 10,
} as const;
