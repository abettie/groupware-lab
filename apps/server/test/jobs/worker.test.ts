// worker の実行。テナントの分離、停止中のテナント、二重実行、失敗、停止を確かめる
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  defineControlJob,
  defineJob,
  enqueue,
  enqueueControl,
  handleControlJob,
  handleExternalJob,
  handleJob,
  jobField,
} from '../../src/platform/jobs/index.ts';
import { createBoss } from '../../src/platform/jobs/boss.ts';
import { deadJobs, redriveJobs } from '../../src/platform/ops/index.ts';
import { rawExecutor } from '../../src/platform/db/raw.ts';
import { createPublicContext } from '../../src/platform/tenant/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { testContext } from '../support/context.ts';
import {
  createMarks,
  jobRows,
  marks,
  retryImmediately,
  startTestWorker,
  waitFor,
} from '../support/jobs.ts';

/** ID ごとの、handler の中で追加で行う処理。attempt は何回目の実行か */
const behaviors = new Map<string, (attempt: number) => Promise<void>>();
const attempts = new Map<string, number>();

async function behave(id: string) {
  const attempt = (attempts.get(id) ?? 0) + 1;
  attempts.set(id, attempt);
  await behaviors.get(id)?.(attempt);
}

const mark = defineJob({ name: 'sample.mark', data: { id: jobField.id() } });
const short = defineJob({ name: 'sample.short', data: { id: jobField.id() }, timeoutSeconds: 1 });
const flaky = defineJob({ name: 'sample.flaky', data: { id: jobField.id() } });
const external = defineJob({ name: 'sample.external', data: { id: jobField.id() } });
const controlMark = defineControlJob({ name: 'sample.control', data: { id: jobField.id() } });

const externalRuns: { id: string; aborted: boolean }[] = [];
const controlRuns: string[] = [];

const markHandler = (job: typeof mark) =>
  handleJob(job, async (_ctx, tx, { id }) => {
    await tx.execute(sql`INSERT INTO sample_marks (ref) VALUES (${id})`);
    await behave(id);
  });

const tenantJobs = [
  markHandler(mark),
  markHandler(short),
  markHandler(flaky),
  handleExternalJob(external, async (ctx, { id }) => {
    externalRuns.push({ id, aborted: ctx.signal.aborted });
    await behave(id);
  }),
];
const controlJobs = [
  handleControlJob(controlMark, (_ctx, _tx, { id }) => {
    controlRuns.push(id);
    return Promise.resolve();
  }),
];

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(2, { tenant: tenantJobs, control: controlJobs });
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  await createMarks(a);
  await createMarks(b);
});

afterAll(() => cluster.close());

const start = () => startTestWorker(cluster, { tenantJobs, controlJobs });

async function add(tenant: TestTenant, job: typeof mark, id = randomUUID()) {
  const ctx = await tenant.open();
  await ctx.db.transaction((tx) => enqueue(ctx, tx, job, { id }));
  return id;
}

const stateOf = async (tenant: TestTenant, name: string, id: string) =>
  (await jobRows(tenant.ops, name)).find((job) => job.data?.data?.['id'] === id)?.state;

const completed = (tenant: TestTenant, name: string, id: string) =>
  waitFor('job の完了', async () => (await stateOf(tenant, name, id)) === 'completed');

const count = async (tenant: TestTenant, id: string) =>
  (await marks(tenant)).filter((ref) => ref === id).length;

/** release を呼ぶまで終わらない処理 */
function gate() {
  let release = () => {};
  let entered = false;
  const wait = new Promise<void>((resolve) => (release = resolve));
  return {
    release: () => {
      release();
    },
    entered: () => entered,
    hold: () => {
      entered = true;
      return wait;
    },
  };
}

describe('テナントの分離', () => {
  it('テナントごとの job は、自分の DB だけを変える。共通 DB と外部の job も動く', async () => {
    const worker = start();
    try {
      const idA = await add(a, mark);
      const idB = await add(b, mark);
      const externalId = await add(a, external);
      const controlId = randomUUID();
      const ctx = Object.freeze({
        ...createPublicContext({ now: testContext().now, log: testContext().log }),
        control: cluster.control,
      });
      await cluster.control.transaction((tx) =>
        enqueueControl(ctx, tx, controlMark, { id: controlId }),
      );
      await completed(a, mark.name, idA);
      await completed(b, mark.name, idB);
      await completed(a, external.name, externalId);
      await waitFor('共通 DB の job', () => controlRuns.includes(controlId));

      expect([await count(a, idA), await count(a, idB)]).toEqual([1, 0]);
      expect([await count(b, idB), await count(b, idA)]).toEqual([1, 0]);
      expect(externalRuns).toContainEqual({ id: externalId, aborted: false });
      await waitFor('job_status', () =>
        worker.entries().some((e) => e['event'] === 'job_status' && e['target'] === a.id),
      );
      // 保守が何回か回った後も、権限の不足による error が出ない
      const monitored = async () => {
        const result = await a.ops.query<{ at: string }>(
          `SELECT monitor_on::text AS at FROM pgboss.queue
           WHERE name = $1 AND monitor_on IS NOT NULL AND maintain_on IS NOT NULL`,
          [mark.name],
        );
        return result.rows[0]?.at;
      };
      let last: string | undefined;
      for (let pass = 0; pass < 3; pass++) {
        await waitFor('保守の実行', async () => ![undefined, last].includes(await monitored()));
        last = await monitored();
      }
      expect(worker.entries().filter((e) => e['level'] === 'error')).toEqual([]);
    } finally {
      await worker.stop();
    }
  });

  it('停止中のテナントの job は取り出さず、再開すると実行する。ほかのテナントは動く', async () => {
    const control = await cluster.ops(cluster.env.names.controlDatabase);
    const setStatus = (status: string) =>
      control.query('UPDATE public.tenants SET status = $2 WHERE id = $1', [a.id, status]);
    const idA = await add(a, mark);
    await setStatus('suspended');
    const worker = start();
    try {
      const idB = await add(b, mark);
      await completed(b, mark.name, idB);
      expect(await stateOf(a, mark.name, idA)).toBe('created');

      await setStatus('active');
      await completed(a, mark.name, idA);
      expect(await count(a, idA)).toBe(1);

      // 動いている間の停止も、次の取り出しから効く
      await setStatus('suspended');
      const late = randomUUID();
      await a.ops.query(
        `INSERT INTO pgboss.job (id, name, data, policy) VALUES (gen_random_uuid(), $1, $2, 'standard')`,
        [mark.name, { data: { id: late } }],
      );
      await completed(b, mark.name, await add(b, mark));
      expect(await stateOf(a, mark.name, late)).toBe('created');
      await setStatus('active');
      await completed(a, mark.name, late);
    } finally {
      await setStatus('active');
      await worker.stop();
    }
  });
});

describe('二重実行', () => {
  it('実行中に止まった worker の job は、期限の後に再実行し、結果は 1 回分になる', async () => {
    await retryImmediately(a.ops, short.name);
    const id = await add(a, short);
    // 取り出したまま完了も失敗もしないことで、process が落ちた状態を作る
    const ctx = await a.open();
    const dead = createBoss(rawExecutor(ctx.db));
    await dead.start();
    expect(await dead.fetch(short.name)).toHaveLength(1);
    await dead.stop({ close: false, graceful: false });
    expect(await stateOf(a, short.name, id)).toBe('active');

    const worker = start();
    try {
      await completed(a, short.name, id);
      expect(await count(a, id)).toBe(1);
    } finally {
      await worker.stop();
    }
  });

  it('期限切れの古い実行が後から commit しようとすると、取り消される', async () => {
    await retryImmediately(a.ops, short.name);
    const slow = gate();
    const id = randomUUID();
    behaviors.set(id, async (attempt) => {
      if (attempt === 1) await slow.hold();
    });
    const workers = [start()];
    try {
      await add(a, short, id);
      await waitFor('1 回目の開始', slow.entered);
      // 打ち切った handler が終わるまで、その worker は取り出さないので、もう 1 つ動かす
      workers.push(start());
      await completed(a, short.name, id);
      expect(await count(a, id)).toBe(1);

      const [first] = workers;
      await waitFor('期限を超えた警告', () =>
        Boolean(first?.entries().some((e) => e['event'] === 'job_worker_warning')),
      );
      expect(first?.entries().find((e) => e['event'] === 'job_worker_warning')).toMatchObject({
        level: 'warn',
        target: a.id,
        warningType: 'handler_overrun',
        job: short.name,
        jobId: expect.any(String) as string,
      });
      slow.release();
      await waitFor('1 回目の失敗', () =>
        Boolean(first?.entries().some((e) => e['event'] === 'job_failed' && e['attempt'] === 1)),
      );
      expect(await count(a, id)).toBe(1);
      expect(await stateOf(a, short.name, id)).toBe('completed');
    } finally {
      slow.release();
      await Promise.all(workers.map((worker) => worker.stop()));
    }
  });
});

describe('失敗', () => {
  it('再試行の上限を超えると dead_letter に移り、ops で確認して戻せる。値は残さない', async () => {
    await retryImmediately(a.ops, flaky.name, 1);
    const value = 'leaked@example.com';
    let broken = true;
    const id = randomUUID();
    behaviors.set(id, () => {
      if (!broken) return Promise.resolve();
      const cause = new Error(`cause ${value}`);
      return Promise.reject(
        Object.assign(new Error(`message ${value}`, { cause }), { code: 'E1' }),
      );
    });
    const worker = start();
    try {
      await add(a, flaky, id);
      await waitFor('dead_letter', async () => (await jobRows(a.ops, 'dead_letter')).length === 1);
      expect(await count(a, id)).toBe(0);

      const stored = await a.ops.query<{ row: string }>(
        `SELECT j::text AS row FROM pgboss.job AS j`,
      );
      expect(stored.rows.map((r) => r.row).join()).not.toContain(value);
      await waitFor('log', () => worker.entries().some((e) => e['event'] === 'job_dead_lettered'));
      expect(worker.lines.join()).not.toContain(value);
      expect(worker.entries().filter((e) => e['event'] === 'job_failed')).toMatchObject([
        { level: 'warn', errorName: 'Error', errorCode: 'E1' },
      ]);

      const found = (await deadJobs(cluster.env)).find((d) => d.target === a.id)?.jobs;
      expect(found).toMatchObject([{ jobName: flaky.name, errorName: 'Error', errorCode: 'E1' }]);
      expect(JSON.stringify(found)).not.toContain(id);

      broken = false;
      expect(await redriveJobs(cluster.env, a.id, mark.name)).toEqual({ count: 0 });
      expect(await redriveJobs(cluster.env, a.id, flaky.name)).toEqual({ count: 1 });
      await waitFor('再実行', async () => (await count(a, id)) === 1);
      expect(await jobRows(a.ops, 'dead_letter')).toEqual([]);
    } finally {
      await worker.stop();
    }
  });

  it('redrive の対象は、control かある テナントだけ', async () => {
    await expect(redriveJobs(cluster.env, 'other')).rejects.toThrow('テナント ID');
    await expect(redriveJobs(cluster.env, randomUUID())).rejects.toThrow('テナントがありません');
    await expect(redriveJobs(cluster.env, 'control')).resolves.toEqual({ count: 0 });
  });
});

describe('停止', () => {
  it('実行中の job を待ってから終わる', async () => {
    const slow = gate();
    const id = randomUUID();
    behaviors.set(id, () => slow.hold());
    const worker = start();
    await add(a, mark, id);
    await waitFor('開始', slow.entered);

    let stopped = false;
    const stopping = worker.stop().then(() => (stopped = true));
    // 停止の処理が始まっても、実行中の間は終わらない
    for (let i = 0; i < 10; i++) await a.ops.query('SELECT 1');
    expect(stopped).toBe(false);
    slow.release();
    await stopping;

    expect(await stateOf(a, mark.name, id)).toBe('completed');
    expect(await count(a, id)).toBe(1);
  });

  it('停止を始めた後は、順番を待っていた job を始めない', async () => {
    const slow = gate();
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
    behaviors.set(first, () => slow.hold());
    behaviors.set(second, () => slow.hold());
    const worker = start();
    try {
      await add(b, mark, first);
      await add(b, flaky, second);
      await waitFor('2 件の開始', () => attempts.has(first) && attempts.has(second));
      await add(b, external, third);
      await waitFor('3 件目の取り出し', async () => {
        return (await stateOf(b, external.name, third)) === 'active';
      });

      const stopping = worker.stop();
      slow.release();
      await stopping;
      expect(attempts.has(third)).toBe(false);
      expect(await stateOf(b, external.name, third)).toBe('retry');
    } finally {
      slow.release();
      await worker.stop();
    }
  });
});
