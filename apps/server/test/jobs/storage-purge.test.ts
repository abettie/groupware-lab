// storage.purge が定期実行に登録され、worker が動かすこと
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enqueue } from '../../src/platform/jobs/index.ts';
import { storageJobs } from '../../src/platform/storage/index.ts';
import { storagePurgeJob } from '../../src/platform/storage/jobs.ts';
import { startUpload } from '../../src/platform/storage/service.ts';
import { withUser } from '../../src/platform/tenant/index.ts';
import { addUser, fakeHasher } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { startTestWorker, waitFor } from '../support/jobs.ts';

let cluster: TestCluster;
let tenant: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1, { tenant: storageJobs });
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
});

afterAll(() => cluster.close());

describe('storage.purge', () => {
  it('migrate の後に、定期実行が登録されている', async () => {
    const { rows } = await tenant.ops.query('SELECT name, cron FROM pgboss.schedule');
    expect(rows).toEqual([{ name: 'storage.purge', cron: '*/10 * * * *' }]);
  });

  it('worker が実行し、件数だけを log に出す', async () => {
    const user = await addUser(tenant, { hasher: fakeHasher().hasher });
    const ctx = withUser(await tenant.open(), { id: user.id, permissions: new Set() });
    // 24 時間より前に始めて、完了していない送信
    const old = Object.freeze({ ...ctx, now: new Date(0) });
    const { fileId } = await startUpload(old, { purpose: 'bbs', fileName: 'a.txt', size: 1 });
    await ctx.db.transaction((tx) => enqueue(ctx, tx, storagePurgeJob, {}));
    const worker = startTestWorker(cluster, { tenantJobs: storageJobs });
    try {
      await waitFor('掃除', () =>
        worker.entries().some((entry) => entry['event'] === 'file_purge'),
      );
    } finally {
      await worker.stop();
    }

    const entry = worker.entries().find((e) => e['event'] === 'file_purge');
    expect(entry).toMatchObject({ purged: 1, failed: 0 });
    const { rows } = await tenant.ops.query('SELECT status FROM files WHERE id = $1', [fileId]);
    expect(rows).toEqual([{ status: 'purged' }]);
  });
});
