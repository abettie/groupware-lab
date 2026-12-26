// メールの job は、少なくとも 1 回送る
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/platform/clock/index.ts';
import { rawExecutor } from '../../src/platform/db/raw.ts';
import { createBoss } from '../../src/platform/jobs/boss.ts';
import { defineJob, enqueue, handleMailJob, jobField } from '../../src/platform/jobs/index.ts';
import { runTenantJob } from '../../src/platform/jobs/run.ts';
import { defineMailTemplate, mail, mailField } from '../../src/platform/mail/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import {
  createMarks,
  createTestMailer,
  jobRows,
  marks,
  retryImmediately,
  startTestWorker,
  waitFor,
} from '../support/jobs.ts';

const template = defineMailTemplate({
  subject: 'お知らせ',
  params: { url: mailField.url() },
  body: ({ url }) => url,
});

const notify = defineJob({
  name: 'sample.notify',
  data: { id: jobField.id(), send: jobField.flag() },
});
const broken = new Set<string>();

const handler = handleMailJob(notify, async (_ctx, tx, { id, send }) => {
  await tx.execute(sql`INSERT INTO sample_marks (ref) VALUES (${id})`);
  if (broken.has(id)) throw new Error('失敗');
  return send ? mail(template, 'user@example.com', { url: `/posts/${id}` }) : null;
});

let cluster: TestCluster;
let tenant: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1, { tenant: [handler] });
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
  await createMarks(tenant);
  await retryImmediately(tenant.ops, notify.name, 1);
});

afterAll(() => cluster.close());

async function add(send: boolean, id = randomUUID()) {
  const ctx = await tenant.open();
  await ctx.db.transaction((tx) => enqueue(ctx, tx, notify, { id, send }));
  return id;
}

const stateOf = async (id: string) =>
  (await jobRows(tenant.ops, notify.name)).find((job) => job.data?.data?.['id'] === id)?.state;

describe('handleMailJob', () => {
  it('commit の後に送る。null なら送らず、tx が失敗したら送らない', async () => {
    const { mailer, sent } = createTestMailer();
    const worker = startTestWorker(cluster, { tenantJobs: [handler], mailer });
    try {
      const failing = randomUUID();
      broken.add(failing);
      await add(true, failing);
      const skipped = await add(false);
      const delivered = await add(true);
      await waitFor('完了', async () => (await stateOf(delivered)) === 'completed');
      await waitFor('完了', async () => (await stateOf(skipped)) === 'completed');
      await waitFor('失敗', async () => (await stateOf(failing)) === 'failed');

      expect(sent).toEqual([
        {
          to: 'user@example.com',
          subject: 'お知らせ',
          text: `https://groupware.example.com/posts/${delivered}`,
        },
      ]);
      expect(await marks(tenant)).not.toContain(failing);
    } finally {
      await worker.stop();
    }
  });

  it('送信の後、完了を記録する前に落ちると、もう 1 通送る', async () => {
    const { mailer, sent } = createTestMailer();
    const id = await add(true);
    // 取り出して送信までを行い、完了を記録しないことで、直後に落ちた状態を作る
    const ctx = await tenant.open();
    const dead = createBoss(rawExecutor(ctx.db));
    await dead.start();
    const [job] = await dead.fetch(notify.name);
    await runTenantJob(handler, ctx, (job?.data as { data: unknown }).data, {
      mailer,
      signal: new AbortController().signal,
    });
    await dead.stop({ close: false, graceful: false });
    expect(sent).toHaveLength(1);
    await tenant.ops.query(
      `UPDATE pgboss.job SET expire_seconds = 1, started_on = $2 WHERE id = $1`,
      [job?.id, new Date(systemClock().getTime() - 60_000)],
    );

    const worker = startTestWorker(cluster, { tenantJobs: [handler], mailer });
    try {
      await waitFor('完了', async () => (await stateOf(id)) === 'completed');
      expect(sent).toHaveLength(2);
      expect(sent[1]).toEqual(sent[0]);
    } finally {
      await worker.stop();
    }
  });

  it('打ち切られた実行は送らない', async () => {
    const { mailer, sent } = createTestMailer();
    const ctx = await tenant.open();
    const attempt = runTenantJob(
      handler,
      ctx,
      { id: randomUUID(), send: true },
      { mailer, signal: AbortSignal.abort() },
    );

    await expect(attempt).rejects.toThrow();
    expect(sent).toEqual([]);
  });
});
