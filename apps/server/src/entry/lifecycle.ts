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

/** 最後の log の書き込みの結果が分かるまで待つ、上限の時間 */
const LOG_FLUSH_MS = 200;

/**
 * log を書いた後に終了する。書いた直後に process.exit すると、stdout の読み手がいないとき、
 * log の library が書き込みを再試行し続けて終わらない。event loop に戻って書き込みの失敗を
 * 処理させてから終了する。ほかに動くものがなければ、待たずに終わる。先に失敗が決まっていれば、その code を保つ
 */
export function exitAfterLog(code: number): void {
  process.exitCode ||= code;
  setTimeout(() => process.exit(), LOG_FLUSH_MS).unref();
}

/**
 * 時間内に取り消されなければ、log を残して失敗で終了する。
 * timer は、ほかに動くものがなくなった process の終了を妨げない
 */
export function startDeadline(log: Logger, ms: number, exit = exitAfterLog): () => void {
  const timer = setTimeout(() => {
    log.error('ops_timeout', new Error('時間内に終わりません'), { timeoutMs: ms });
    exit(1);
  }, ms);
  timer.unref();
  return () => {
    clearTimeout(timer);
  };
}

/**
 * 捕まえていない例外を、掃除した log にして終了する。
 * 既定の表示は、drizzle の error の message に入った値がそのまま出る
 */
export function logUncaughtExceptions(log: Logger): void {
  process.on('uncaughtException', (error) => {
    log.error('uncaught_exception', error);
    exitAfterLog(1);
  });
}
