import type { Logger } from '../platform/log/index.ts';

/**
 * SIGTERM か SIGINT を待つ。2 回目以降は無視する(Ctrl+C は process group と npm の両方から届く)。
 * コンテナの PID 1 は受け取る設定のない signal を無視するので、起動の前に呼ぶ。
 */
export function waitForStopSignal(): Promise<NodeJS.Signals> {
  return new Promise((resolve) => {
    // signal の待ち受けだけでは process が終わるので、timer で動かし続ける
    const keepAlive = setInterval(() => undefined, 60_000);
    const stop = (signal: NodeJS.Signals) => {
      clearInterval(keepAlive);
      resolve(signal);
    };
    process.on('SIGTERM', stop).on('SIGINT', stop);
  });
}

/**
 * 捕まえていない例外を、掃除した log にして終了する。
 * 既定の表示は、drizzle の error の message に入った値がそのまま出る
 */
export function logUncaughtExceptions(log: Logger): void {
  process.on('uncaughtException', (error) => {
    log.error('uncaught_exception', error);
    process.exit(1);
  });
}
