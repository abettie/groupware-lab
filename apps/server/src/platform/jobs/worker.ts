// job の取り出しと実行。テナントごとと共通 DB に、pg-boss を 1 つずつ動かす
import { setTimeout as sleep } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import type { JobWithMetadata, PgBoss } from 'pg-boss';
import type { Clock } from '../clock/index.ts';
import type { ControlDb, ControlTx } from '../db/control.ts';
import type { TenantTx } from '../db/index.ts';
import { rawExecutor } from '../db/raw.ts';
import type { EventSender } from '../events/index.ts';
import { describeError } from '../log/describe-error.ts';
import type { Logger } from '../log/index.ts';
import type { Mailer } from '../mail/index.ts';
import { tenants } from '../tenant/control-schema.ts';
import { createPublicContext, type TenantConnections } from '../tenant/index.ts';
import { createBoss, DEAD_LETTER, type ExecuteSql } from './boss.ts';
import { assertUniqueJobs } from './define.ts';
import type { ControlJobHandler, TenantJobHandler } from './handlers.ts';
import { runControlJob, runTenantJob } from './run.ts';
import { warningFields } from './warning.ts';

export interface WorkerIntervals {
  /** 利用中のテナントを読み直す間隔 */
  refresh: number;
  /** job_status を出す間隔 */
  status: number;
  /** job を取り出す間隔 */
  polling: number;
  /** 期限切れと保存期間の処理の間隔 */
  supervise: number;
  /** 定期実行を確かめる間隔 */
  cron: number;
}

/** 秒 */
const INTERVALS: WorkerIntervals = {
  refresh: 15,
  status: 300,
  polling: 5,
  supervise: 60,
  cron: 30,
};

export interface JobWorkerOptions {
  connections: TenantConnections;
  control: ControlDb;
  clock: Clock;
  log: Logger;
  mailer: Mailer;
  events: EventSender;
  tenantJobs: readonly TenantJobHandler[];
  controlJobs: readonly ControlJobHandler[];
  intervals?: Partial<WorkerIntervals>;
}

const CONTROL = 'control';
/**
 * 1 つの DB で同時に実行する handler の数。pool の接続を使い切らない。
 * 共通 DB は 1。テナント側が 1 文ごとに共通 DB の pool を使うので、接続を残す
 */
const CONCURRENCY = { control: 1, tenant: 2 };
const STOP_TIMEOUT_MS = 20_000;
/** 使わない機能(job の依存関係)の定期の書き込みを、1 日 1 回にする */
const FLOW_INTERVAL_SECONDS = 24 * 60 * 60;
const REPORT_INTERVAL_MS = 60_000;

/** テナント ID か control と、その DB */
interface Instance {
  target: string;
  boss: PgBoss;
  executeSql: ExecuteSql;
}

type Handler = TenantJobHandler | ControlJobHandler;

/** job の行と pg-boss の log に、値の入りうる message などを残さない */
function sanitize(error: unknown): Error {
  const { name, code } = describeError(error);
  const safe = new Error(code === undefined ? name : `${name} ${code}`);
  safe.name = name;
  safe.stack = safe.message;
  return code === undefined ? safe : Object.assign(safe, { code });
}

function createLimit(max: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (active < max) active++;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

export function startJobWorker(options: JobWorkerOptions): { stop(): Promise<void> } {
  const { connections, control, clock, log, mailer, events, tenantJobs, controlJobs } = options;
  assertUniqueJobs([...tenantJobs, ...controlJobs].map((handler) => handler.job));
  const intervals = { ...INTERVALS, ...options.intervals };
  const instances = new Map<string, Instance>();
  const stopping = new Set<Promise<void>>();
  const stopped = new AbortController();
  const reported = new Map<string, number>();

  /** 同じ DB の同じ内容は、1 分に 1 回まで */
  function throttled(...parts: unknown[]): boolean {
    const key = parts.join(' ');
    const now = clock().getTime();
    if (now - (reported.get(key) ?? -Infinity) < REPORT_INTERVAL_MS) return true;
    reported.set(key, now);
    return false;
  }

  function report(target: string, event: string, error: unknown) {
    const { name, code, reason } = describeError(error);
    if (!throttled(target, event, name, code, reason)) log.error(event, error, { target });
  }

  /** テナントは、1 文ごとに利用中であることを確かめる。停止中の job は取り出されない */
  function executorOf(target: string): ExecuteSql {
    if (target === CONTROL) return rawExecutor(control);
    return async (text, values) => {
      const base = createPublicContext({ now: clock(), log });
      const ctx = await connections.open(target, base);
      return rawExecutor(ctx.db)(text, values);
    };
  }

  async function execute(
    { target, boss }: Instance,
    handler: Handler,
    job: JobWithMetadata<unknown>,
  ) {
    const { data, originRequestId } = (job.data ?? {}) as {
      data?: unknown;
      originRequestId?: unknown;
    };
    const jobLog = log.child({
      job: handler.job.name,
      jobId: job.id,
      attempt: job.retryCount + 1,
      originRequestId: typeof originRequestId === 'string' ? originRequestId : null,
    });
    const base = createPublicContext({ now: clock(), log: jobLog });
    let contextLog = base.log;

    /** 取り出した試行がまだ有効なときだけ完了にする。そうでなければ、変更ごと取り消す */
    const complete = async (tx: TenantTx | ControlTx) => {
      const { affected } = await boss.complete(handler.job.name, [job], undefined, {
        db: { executeSql: rawExecutor(tx) },
      });
      if (affected !== 1) throw new Error('job の実行権がなくなりました');
    };

    try {
      if (
        handler.kind === 'control' ||
        handler.kind === 'control_mail' ||
        handler.kind === 'control_external'
      ) {
        const ctx = Object.freeze({ ...base, control });
        const options = { mailer, events, signal: job.signal, complete };
        await runControlJob(handler, ctx, data, options);
      } else {
        const ctx = await connections.open(target, base);
        contextLog = ctx.log;
        await runTenantJob(handler, ctx, data, { mailer, signal: job.signal, complete });
      }
    } catch (error) {
      if (job.retryCount >= job.retryLimit) {
        contextLog.error('job_dead_lettered', error);
      } else {
        const { name, code } = describeError(error);
        contextLog.warn('job_failed', { errorName: name, errorCode: code ?? null });
      }
      throw sanitize(error);
    }
  }

  async function startInstance(target: string): Promise<void> {
    const handlers: readonly Handler[] = target === CONTROL ? controlJobs : tenantJobs;
    const executeSql = executorOf(target);
    const boss = createBoss(executeSql, {
      supervise: true,
      superviseIntervalSeconds: intervals.supervise,
      monitorIntervalSeconds: intervals.supervise,
      schedule: handlers.some((handler) => handler.job.schedule !== undefined),
      cronMonitorIntervalSeconds: Math.min(intervals.cron, 45),
      flowIntervalSeconds: FLOW_INTERVAL_SECONDS,
    });
    boss.on('error', (error) => {
      report(target, 'job_worker_error', error);
    });
    const queues = new Set([DEAD_LETTER, ...handlers.map((handler) => handler.job.name)]);
    boss.on('warning', (warning) => {
      const fields = warningFields(warning, queues);
      if (throttled(target, 'job_worker_warning', fields.warningType, fields.job)) return;
      log.warn('job_worker_warning', { target, ...fields });
    });
    const instance = { target, boss, executeSql };
    const limit = createLimit(target === CONTROL ? CONCURRENCY.control : CONCURRENCY.tenant);
    try {
      await boss.start();
      for (const handler of handlers) {
        await boss.work(
          handler.job.name,
          {
            batchSize: 1,
            includeMetadata: true,
            pollingIntervalSeconds: intervals.polling,
            burstWhenBatchFull: true,
          },
          ([job]) =>
            limit(async () => {
              // 順番を待つ間に打ち切られた job と、停止を始めた後の job は、実行しない
              if (!job || job.signal.aborted || stopped.signal.aborted) {
                throw new Error('job は打ち切られました');
              }
              await execute(instance, handler, job);
            }),
        );
      }
    } catch (error) {
      await boss.stop({ close: false, graceful: false });
      throw error;
    }
    instances.set(target, instance);
  }

  function stopInstance({ target, boss }: Instance): void {
    instances.delete(target);
    const done = boss
      .stop({ close: false, graceful: true, timeout: STOP_TIMEOUT_MS })
      .catch((error: unknown) => {
        report(target, 'job_worker_error', error);
      })
      .finally(() => stopping.delete(done));
    stopping.add(done);
  }

  async function refresh() {
    let targets: string[] | undefined;
    try {
      const active = await control
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.status, 'active'));
      targets = [CONTROL, ...active.map((tenant) => tenant.id)];
    } catch (error) {
      report(CONTROL, 'job_refresh_failed', error);
    }
    if (stopped.signal.aborted) return;
    // 読めなかったときは、動いているものを止めない
    for (const instance of [...instances.values()]) {
      if (targets && !targets.includes(instance.target)) stopInstance(instance);
    }
    await Promise.all(
      (targets ?? [CONTROL])
        .filter((target) => !instances.has(target))
        .map((target) =>
          startInstance(target).catch((error: unknown) => {
            report(target, 'job_worker_start_failed', error);
          }),
        ),
    );
  }

  /** DB ごとに 1 行。監視がこの項目を使う */
  async function logStatus() {
    for (const { target, executeSql } of [...instances.values()]) {
      try {
        const { rows } = await executeSql(
          `SELECT
             (count(*) FILTER (WHERE name = $1))::int AS dead_letter,
             (count(*) FILTER (WHERE name <> $1 AND state < 'active' AND start_after <= $2))::int AS ready,
             extract(epoch FROM $2 - min(start_after)
               FILTER (WHERE name <> $1 AND state < 'active' AND start_after <= $2))::int AS oldest
           FROM pgboss.job`,
          [DEAD_LETTER, clock()],
        );
        const row = rows[0] as { dead_letter: number; ready: number; oldest: number | null };
        log.info('job_status', {
          target,
          deadLetterCount: row.dead_letter,
          readyCount: row.ready,
          oldestReadySeconds: row.oldest ?? 0,
        });
      } catch (error) {
        report(target, 'job_status_failed', error);
      }
    }
  }

  async function every(seconds: number, run: () => Promise<void>) {
    while (!stopped.signal.aborted) {
      await run().catch((error: unknown) => {
        report(CONTROL, 'job_worker_error', error);
      });
      // 停止すると reject する
      await sleep(seconds * 1000, undefined, { signal: stopped.signal }).catch(() => {});
    }
  }

  const refreshing = every(intervals.refresh, refresh);
  const statusing = (async () => {
    await sleep(intervals.status * 1000, undefined, { signal: stopped.signal }).catch(() => {});
    await every(intervals.status, logStatus);
  })();

  return {
    async stop() {
      stopped.abort();
      // 先に取り出しを止める。開始の途中のものは、refresh の終了の後に止める
      for (const instance of [...instances.values()]) stopInstance(instance);
      await Promise.all([refreshing, statusing]);
      for (const instance of [...instances.values()]) stopInstance(instance);
      await Promise.all(stopping);
    },
  };
}
