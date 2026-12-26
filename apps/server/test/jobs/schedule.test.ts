// 定期実行と、定義の反映
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defineJob, handleJob, jobField } from '../../src/platform/jobs/index.ts';
import { setUpTenantDatabase } from '../../src/platform/ops/databases.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { jobRows, startTestWorker, waitFor } from '../support/jobs.ts';

const every = defineJob({ name: 'sample.every', data: {}, schedule: '* * * * *' });
let runs = 0;
const handler = handleJob(every, () => {
  runs++;
  return Promise.resolve();
});

let cluster: TestCluster;
let tenant: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1, { tenant: [handler] });
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
});

afterAll(() => cluster.close());

const schedules = async () => {
  const result = await tenant.ops.query<{ name: string; cron: string; timezone: string }>(
    'SELECT name, cron, timezone FROM pgboss.schedule ORDER BY name',
  );
  return result.rows;
};

const cronOn = async () => {
  const result = await tenant.ops.query<{ at: Date | null }>(
    'SELECT cron_on AS at FROM pgboss.version',
  );
  return result.rows[0]?.at?.getTime() ?? 0;
};

describe('定期実行', () => {
  it('worker が 2 つあっても、1 回分は 1 つだけ登録する', async () => {
    // 定義より前の回は登録されないので、次の分まで待たずに済むように、登録済みの日時を戻す
    await tenant.ops.query(`UPDATE pgboss.schedule SET sent_on = sent_on - interval '1 hour'`);
    const workers = [1, 2].map(() => startTestWorker(cluster, { tenantJobs: [handler] }));
    try {
      await waitFor('実行', () => runs > 0);
      // 確認が何回か進んでも、増えないことを確かめる
      let seen = await cronOn();
      for (let i = 0; i < 3; i++) {
        await waitFor('次の確認', async () => (await cronOn()) > seen);
        seen = await cronOn();
      }
      // 待つ間に分が変わると 2 回分になるので、回(分の枠)の数と job の数を比べる
      const counts = await tenant.ops.query<{ jobs: number; slots: number }>(
        `SELECT count(*) FILTER (WHERE name = $1)::int AS jobs,
           count(DISTINCT singleton_on)
             FILTER (WHERE name = '__pgboss__send-it' AND data->>'name' = $1)::int AS slots
         FROM pgboss.job`,
        [every.name],
      );
      expect(counts.rows[0]?.jobs).toBeGreaterThan(0);
      expect(counts.rows[0]?.jobs).toBe(counts.rows[0]?.slots);
      expect((await jobRows(tenant.ops, every.name))[0]?.data).toEqual({ data: {} });
      expect(workers.flatMap((w) => w.entries()).filter((e) => e['level'] === 'error')).toEqual([]);
    } finally {
      await Promise.all(workers.map((worker) => worker.stop()));
    }
  });

  it('migrate で、定義の追加、変更、削除を反映する。消えた queue は残す', async () => {
    const changed = defineJob({
      name: every.name,
      data: {},
      schedule: '0 3 * * *',
      timeoutSeconds: 300,
    });
    const added = defineJob({ name: 'sample.added', data: {}, schedule: '0 4 * * *' });
    const unscheduled = defineJob({ name: every.name, data: { id: jobField.id() } });
    const apply = (tenantJobs: readonly (typeof changed | typeof unscheduled)[]) =>
      setUpTenantDatabase({ ...cluster.env, jobs: { tenant: tenantJobs, control: [] } }, tenant.id);
    const queues = async () => {
      const result = await tenant.ops.query<{ name: string; seconds: number }>(
        `SELECT name, expire_seconds AS seconds FROM pgboss.queue
         WHERE name LIKE 'sample.%' ORDER BY name`,
      );
      return result.rows;
    };
    expect(await schedules()).toEqual([
      { name: every.name, cron: '* * * * *', timezone: 'Asia/Tokyo' },
    ]);

    await apply([changed, added]);
    expect(await schedules()).toEqual([
      { name: 'sample.added', cron: '0 4 * * *', timezone: 'Asia/Tokyo' },
      { name: every.name, cron: '0 3 * * *', timezone: 'Asia/Tokyo' },
    ]);
    expect(await queues()).toContainEqual({ name: every.name, seconds: 300 });

    await apply([unscheduled]);
    expect(await schedules()).toEqual([]);
    expect((await queues()).map((queue) => queue.name)).toEqual(['sample.added', every.name]);
  });
});
