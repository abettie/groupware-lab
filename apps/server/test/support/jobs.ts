// job のテストの共通部品
import { setTimeout as sleep } from 'node:timers/promises';
import type pg from 'pg';
import { systemClock } from '../../src/platform/clock/index.ts';
import {
  startJobWorker,
  type ControlJobHandler,
  type TenantJobHandler,
} from '../../src/platform/jobs/index.ts';
import type { EventSender } from '../../src/platform/events/index.ts';
import { renderMail, type Mail, type Mailer } from '../../src/platform/mail/index.ts';
import type { TestCluster, TestTenant } from './cluster.ts';
import { captureLog } from './context.ts';

/** 固定の時間を待たずに、条件が満たされるまで待つ */
export async function waitFor(
  what: string,
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = systemClock().getTime() + timeoutMs;
  while (!(await condition())) {
    if (systemClock().getTime() > deadline) throw new Error(`時間内に満たされません: ${what}`);
    await sleep(50);
  }
}

export function createTestMailer() {
  const sent: ReturnType<typeof renderMail>[] = [];
  const mailer: Mailer = {
    send: (message: Mail) => {
      sent.push(renderMail(message, 'https://groupware.example.com'));
      return Promise.resolve();
    },
  };
  return { mailer, sent };
}

/** 送った回数を数える。error を渡すと、送信を失敗させる */
export function createTestEvents(error?: Error) {
  const sent: AbortSignal[] = [];
  const events: EventSender = {
    requestProvisioning: (signal) => {
      sent.push(signal);
      return error ? Promise.reject(error) : Promise.resolve();
    },
  };
  return { events, sent };
}

export interface TestWorkerOptions {
  tenantJobs?: readonly TenantJobHandler[];
  controlJobs?: readonly ControlJobHandler[];
  mailer?: Mailer;
  events?: EventSender;
}

/** 間隔を短くした worker。log は読める */
export function startTestWorker(
  cluster: TestCluster,
  {
    tenantJobs = [],
    controlJobs = [],
    mailer = createTestMailer().mailer,
    events = createTestEvents().events,
  }: TestWorkerOptions,
) {
  const captured = captureLog();
  const connections = cluster.createConnections({ poolMax: 4 });
  const worker = startJobWorker({
    connections,
    control: cluster.control,
    clock: systemClock,
    log: captured.log,
    mailer,
    events,
    tenantJobs,
    controlJobs,
    intervals: { refresh: 0.2, status: 0.5, polling: 0.5, supervise: 1, cron: 1 },
  });
  return {
    ...captured,
    // 接続も閉じる(worker を繰り返し動かすと、pool が積み上がる)。2 回呼んでもよい
    stop: async () => {
      await worker.stop();
      await connections.close();
    },
  };
}

export interface JobRow {
  id: string;
  name: string;
  state: string;
  data: { data?: Record<string, unknown>; originRequestId?: string } | null;
  output: unknown;
}

export async function jobRows(client: pg.Client, name: string): Promise<JobRow[]> {
  const result = await client.query<JobRow>(
    'SELECT id, name, state, data, output FROM pgboss.job WHERE name = $1 ORDER BY created_on, id',
    [name],
  );
  return result.rows;
}

/** 再試行を待たせない。登録の前に呼ぶ(job は登録の時点の設定を持つ) */
export async function retryImmediately(client: pg.Client, name: string, limit = 5) {
  await client.query(
    `UPDATE pgboss.queue SET retry_limit = $2, retry_delay = 0, retry_backoff = false,
       retry_delay_max = NULL WHERE name = $1`,
    [name, limit],
  );
}

/** 業務の結果の代わりに、行を足す table */
export async function createMarks(tenant: TestTenant): Promise<void> {
  await tenant.ops.query(
    `CREATE TABLE sample_marks (id uuid PRIMARY KEY DEFAULT uuidv7(), ref uuid NOT NULL);
     GRANT SELECT, INSERT ON sample_marks TO "${tenant.appUser}"`,
  );
}

export async function marks(tenant: TestTenant): Promise<string[]> {
  const result = await tenant.ops.query<{ ref: string }>(
    'SELECT ref FROM sample_marks ORDER BY ref',
  );
  return result.rows.map((row) => row.ref);
}
