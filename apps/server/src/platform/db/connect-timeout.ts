/** 時間内に接続を得られなかった(pool の空き待ち、新しい接続)。応答では 503 にする */
export class DbConnectTimeoutError extends Error {
  override name = 'DbConnectTimeoutError';

  constructor(cause: unknown) {
    super('DB の接続が時間切れになりました(timeout)', { cause });
  }
}

// pg-pool と pg は、時間切れを message でしか区別できない。実際の library で test する
const messages = new Set([
  // pool の空き待ち
  'timeout exceeded when trying to connect',
  // 新しい接続(pg-pool の timer と、pg の timer)
  'Connection terminated due to connection timeout',
  'timeout expired',
]);

export const isConnectTimeout = (error: unknown): boolean =>
  error instanceof Error && messages.has(error.message);
