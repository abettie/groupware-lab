// ops の起動を依頼する job(docs/design/detail/tenant-admin.md 9 章)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantControlJobs } from '../../src/control/tenants/jobs.ts';
import { requestProvisioningJob } from '../../src/control/tenants/job-types.ts';
import { systemClock } from '../../src/platform/clock/index.ts';
import { enqueueControl } from '../../src/platform/jobs/index.ts';
import { createPublicContext } from '../../src/platform/tenant/index.ts';
import { createTestCluster, type TestCluster } from '../support/cluster.ts';
import { silentLog } from '../support/context.ts';
import { createTestEvents, jobRows, startTestWorker, waitFor } from '../support/jobs.ts';
import { controlOps } from '../support/system-auth.ts';

const name = requestProvisioningJob.name;
let cluster: TestCluster;

beforeAll(async () => {
  cluster = await createTestCluster({ control: tenantControlJobs });
});

afterAll(() => cluster.close());

/** job を 1 つ登録して、worker が 1 回実行し終えるまで待つ */
async function runOnce(events: ReturnType<typeof createTestEvents>, state: string) {
  const client = await controlOps(cluster);
  // 定期実行や前の回の job が混ざらないようにする
  await client.query('DELETE FROM pgboss.job WHERE name = $1', [name]);
  await client.query('DELETE FROM pgboss.schedule WHERE name = $1', [name]);
  const ctx = Object.freeze({
    ...createPublicContext({ now: systemClock(), log: silentLog }),
    control: cluster.control,
  });
  await cluster.control.transaction((tx) => enqueueControl(ctx, tx, requestProvisioningJob, {}));
  const worker = startTestWorker(cluster, {
    controlJobs: tenantControlJobs,
    events: events.events,
  });
  try {
    await waitFor(state, async () => (await jobRows(client, name))[0]?.state === state);
  } finally {
    await worker.stop();
  }
}

async function addTenant(status: 'provisioning' | 'active') {
  const client = await controlOps(cluster);
  const code = `t-${randomUUID().slice(0, 8)}`;
  await client.query('INSERT INTO tenants (code, name, status) VALUES ($1, $1, $2)', [
    code,
    status,
  ]);
}

describe('tenant.request_provisioning', () => {
  it('10 分ごとに実行する', () => {
    expect(requestProvisioningJob.schedule).toBe('*/10 * * * *');
  });

  it('作成待ちがなければ送らない', async () => {
    await addTenant('active');
    const events = createTestEvents();

    await runOnce(events, 'completed');

    expect(events.sent).toHaveLength(0);
  });

  it('作成待ちがあれば、何件でも 1 回だけ送る', async () => {
    await addTenant('provisioning');
    await addTenant('provisioning');
    const events = createTestEvents();

    await runOnce(events, 'completed');

    expect(events.sent).toHaveLength(1);
  });

  it('送れなければ再試行にする', async () => {
    await addTenant('provisioning');
    const events = createTestEvents(new Error('unreachable'));

    await runOnce(events, 'retry');

    expect(events.sent).toHaveLength(1);
  });
});
