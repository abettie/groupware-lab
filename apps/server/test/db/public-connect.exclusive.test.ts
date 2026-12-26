import { afterAll, beforeAll, expect, it } from 'vitest';
import { setUpTenantDatabase } from '../../src/platform/ops/databases.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { messageOf } from '../support/errors.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
});

afterAll(() => cluster.close());

it('PUBLIC に CONNECT が戻ると、その DB も、ほかのテナントも検査に通らない', async () => {
  await a.ops.query(`GRANT CONNECT ON DATABASE ${a.database} TO PUBLIC`);
  try {
    expect(await messageOf(setUpTenantDatabase(cluster.env, a.id))).toContain(
      'ほかの user がこの DB に接続できる',
    );
    expect(await messageOf(setUpTenantDatabase(cluster.env, b.id))).toContain(
      `アプリ用の user がほかの DB に接続できる: ${a.database}`,
    );
  } finally {
    await a.ops.query(`REVOKE CONNECT ON DATABASE ${a.database} FROM PUBLIC`);
  }
  await setUpTenantDatabase(cluster.env, a.id);
  await setUpTenantDatabase(cluster.env, b.id);
});
