import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantDatabaseName } from '../../src/platform/db/internal.ts';
import type { OpsEnvironment } from '../../src/platform/ops/index.ts';
import { seed, type SeededUser } from '../../src/platform/ops/seed.ts';
import { createAuthFixture } from '../support/auth.ts';
import { createTestCluster, type TestCluster } from '../support/cluster.ts';

let cluster: TestCluster;

beforeAll(async () => {
  cluster = await createTestCluster();
});

afterAll(() => cluster.close());

const tenantDb = async (code: string) => {
  const control = await cluster.ops(cluster.env.names.controlDatabase);
  const result = await control.query<{ id: string }>('SELECT id FROM tenants WHERE code = $1', [
    code,
  ]);
  return cluster.ops(tenantDatabaseName(result.rows[0]?.id ?? ''));
};

describe('seed', () => {
  it('local でなければ、何もせずに失敗する', async () => {
    // 使えば error になる env
    const env = null as unknown as OpsEnvironment;

    await expect(seed(env, 'aws')).rejects.toThrow('local だけ');
  });

  it('実行のたびにパスワードを作り直し、無効にした人は戻さない', async () => {
    const fixture = createAuthFixture(cluster);
    const first = await seed(cluster.env, 'local');

    expect(first.map((u) => `${u.tenantCode}/${u.loginId}`)).toEqual([
      'alpha/admin',
      'alpha/member',
      'beta/admin',
      'beta/member',
    ]);
    expect(new Set(first.map((u) => u.password)).size).toBe(4);
    for (const { password } of first) expect(password.length).toBeGreaterThanOrEqual(24);
    const [admin, member] = first as [SeededUser, SeededUser];
    const cookie = await fixture.signIn({ ...admin, id: '' });
    const alpha = await tenantDb('alpha');
    await alpha.query(`UPDATE users SET disabled_at = now() WHERE login_id = 'member'`);

    const second = await seed(cluster.env, 'local');

    expect(second[0]?.password).not.toBe(admin.password);
    expect((await fixture.send('GET', '/api/me', { cookie })).status).toBe(401);
    expect((await fixture.login(admin)).status).toBe(401);
    expect((await fixture.login(second[0] ?? {})).status).toBe(204);
    expect((await fixture.login(second[1] ?? member)).status).toBe(401);
    const users = await alpha.query<{ text: string; email: string; disabled: boolean }>(
      `SELECT concat(u::text, c::text) AS text, email, disabled_at IS NOT NULL AS disabled
       FROM users u JOIN user_credentials c ON c.user_id = u.id ORDER BY login_id`,
    );
    expect(users.rows).toMatchObject([
      { email: 'admin@alpha.example', disabled: false },
      { email: 'member@alpha.example', disabled: true },
    ]);
    // 2 回実行しても、ロールは admin の 1 行だけ
    const assigned = await alpha.query(
      `SELECT login_id, role FROM user_roles r JOIN users u ON u.id = r.user_id`,
    );
    expect(assigned.rows).toEqual([{ login_id: 'admin', role: 'tenant_admin' }]);
    const stored = users.rows.map((row) => row.text).join();
    for (const { password } of [...first, ...second]) expect(stored).not.toContain(password);
  });
});
