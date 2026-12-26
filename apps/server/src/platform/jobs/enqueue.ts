// job の登録。業務の変更と同じ transaction で登録し、pool から別の接続を取らない
import type { PgBoss } from 'pg-boss';
import { assertControlTx, type ControlDb, type ControlTx } from '../db/control.ts';
import { assertSameTenant, type TenantTx } from '../db/index.ts';
import { rawExecutor, type RawExecutor } from '../db/raw.ts';
import type { ControlContext, TenantContext } from '../tenant/index.ts';
import { createBoss } from './boss.ts';
import { parseJobData, type JobDefinition, type JobFields, type JobInput } from './define.ts';

export interface EnqueueOptions {
  startAfter?: Date;
}

interface Sender {
  boss: PgBoss;
  queues: ReadonlySet<string>;
}

/** db ごとに 1 つ */
const senders = new WeakMap<object, Promise<Sender>>();

const CHUNK = 1000;

/** 開始の問い合わせは tx で行う。開始の後は、send と insert に渡す tx だけを使う */
async function createSender(executor: RawExecutor): Promise<Sender> {
  let current: RawExecutor | undefined = executor;
  const boss = createBoss((text, values) => {
    if (!current) throw new Error('job の登録に使う transaction がありません');
    return current(text, values);
  });
  boss.on('error', () => {});
  try {
    await boss.start();
    const queues = await boss.getQueues();
    return { boss, queues: new Set(queues.map((queue) => queue.name)) };
  } finally {
    await boss.stop({ close: false, graceful: false });
    current = undefined;
  }
}

async function senderFor(db: object, executor: RawExecutor): Promise<Sender> {
  const existing = senders.get(db);
  if (existing) {
    // ほかの transaction での開始が失敗したら、自分の transaction でやり直す
    return existing.catch(() => senderFor(db, executor));
  }
  const created = createSender(executor);
  senders.set(db, created);
  created.catch(() => senders.delete(db));
  return created;
}

async function insert(
  db: ControlDb | TenantContext['db'],
  tx: ControlTx | TenantTx,
  job: JobDefinition,
  items: readonly unknown[],
  originRequestId: string,
  { startAfter }: EnqueueOptions,
): Promise<void> {
  const payloads = items.map((data) => ({ data: parseJobData(job, data), originRequestId }));
  if (payloads.length === 0) return;
  const executor = rawExecutor(tx);
  const { boss, queues } = await senderFor(db, executor);
  if (!queues.has(job.name)) {
    senders.delete(db);
    throw new Error(`job の queue がありません。ops の migrate を実行してください: ${job.name}`);
  }
  const options = { db: { executeSql: executor } };
  const after = startAfter && { startAfter };
  for (let start = 0; start < payloads.length; start += CHUNK) {
    const chunk = payloads.slice(start, start + CHUNK);
    await boss.insert(
      job.name,
      chunk.map((data) => ({ data, ...after })),
      options,
    );
  }
}

export async function enqueueMany<F extends JobFields>(
  ctx: TenantContext,
  tx: TenantTx,
  job: JobDefinition<'tenant', F>,
  items: readonly JobInput<F>[],
  options: EnqueueOptions = {},
): Promise<void> {
  assertSameTenant(ctx, tx);
  await insert(ctx.db, tx, job, items, ctx.request.id, options);
}

export async function enqueue<F extends JobFields>(
  ctx: TenantContext,
  tx: TenantTx,
  job: JobDefinition<'tenant', F>,
  data: JobInput<F>,
  options: EnqueueOptions = {},
): Promise<void> {
  await enqueueMany(ctx, tx, job, [data], options);
}

export async function enqueueControlMany<F extends JobFields>(
  ctx: ControlContext,
  tx: ControlTx,
  job: JobDefinition<'control', F>,
  items: readonly JobInput<F>[],
  options: EnqueueOptions = {},
): Promise<void> {
  assertControlTx(tx);
  await insert(ctx.control, tx, job, items, ctx.request.id, options);
}

export async function enqueueControl<F extends JobFields>(
  ctx: ControlContext,
  tx: ControlTx,
  job: JobDefinition<'control', F>,
  data: JobInput<F>,
  options: EnqueueOptions = {},
): Promise<void> {
  await enqueueControlMany(ctx, tx, job, [data], options);
}
