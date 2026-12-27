// ops の、システム管理者の操作と監査ログ
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authControlJobs } from '../../src/platform/auth/index.ts';
import {
  createSystemAdmin,
  disableSystemAdmin,
  migrateAll,
  redriveJobs,
  resetSystemAdmin,
} from '../../src/platform/ops/index.ts';
import {
  createTestCluster,
  createTestTenants,
  type TestCluster,
  type TestTenant,
} from '../support/cluster.ts';
import { captureLog } from '../support/context.ts';
import { messageOf } from '../support/errors.ts';
import { jobRows } from '../support/jobs.ts';
import { controlOps, newLoginId } from '../support/system-auth.ts';

let cluster: TestCluster;
let tenant: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1, { control: authControlJobs });
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
});

afterAll(() => cluster.close());

const query = async <T extends object>(statement: string, values: unknown[] = []) =>
  (await (await controlOps(cluster)).query<T>(statement, values)).rows;

const newAdmin = () => {
  const loginId = newLoginId();
  return { loginId, email: `${loginId}@test.example` };
};

const auditOf = (action: string) =>
  query<Record<string, unknown>>(
    `SELECT actor_type, actor_id, target_type, target_id, detail, request_id
     FROM control_audit_logs WHERE action = $1 ORDER BY id`,
    [action],
  );

const state = () =>
  query(
    `SELECT (SELECT json_agg(a ORDER BY a.id) FROM system_admins a)::text AS admins,
       (SELECT count(*) FROM control_audit_logs) AS logs,
       (SELECT count(*) FROM pgboss.job) AS jobs`,
  );

const actor = { actor_type: 'ops', actor_id: null, request_id: expect.any(String) as string };

describe('system-admin-create', () => {
  it('作成と監査ログと job の登録を行う', async () => {
    const input = newAdmin();

    const id = await createSystemAdmin(cluster.env, {
      loginId: ` ${input.loginId.toUpperCase()} `,
      email: input.email,
    });

    expect((await auditOf('system_admin.created')).at(-1)).toEqual({
      ...actor,
      target_type: 'system_admin',
      target_id: id,
      detail: input,
    });
    const jobs = await jobRows(await controlOps(cluster), 'system_auth.password_link');
    expect(jobs.at(-1)?.data).toMatchObject({
      data: { systemAdminId: id },
      originRequestId: (await auditOf('system_admin.created')).at(-1)?.['request_id'],
    });
  });

  it('同じログイン ID は error で、何も変わらない', async () => {
    const input = newAdmin();
    await createSystemAdmin(cluster.env, input);
    const before = await state();

    const message = await messageOf(
      createSystemAdmin(cluster.env, { ...input, email: 'other@test.example' }),
    );

    expect(message).toContain('すでにあります');
    expect(await state()).toEqual(before);
  });

  it.each([
    { loginId: 'no spaces allowed', email: 'valid@test.example' },
    { loginId: 'valid-id', email: 'not an address' },
    { loginId: 'valid-id', email: `${'a'.repeat(250)}@test.example` },
  ])('不正な入力は error で、message に値がない', async (input) => {
    const before = await state();

    const message = await messageOf(createSystemAdmin(cluster.env, input));

    expect(message).toContain('形式が正しくありません');
    expect(message).not.toContain(input.loginId);
    expect(message).not.toContain(input.email);
    expect(await state()).toEqual(before);
  });

  it('job を登録できなければ、システム管理者も残らない', async () => {
    // job の定義がないので、queue がない
    const empty = await createTestCluster();
    try {
      await expect(createSystemAdmin(empty.env, newAdmin())).rejects.toThrow('queue');
      const client = await controlOps(empty);
      const rows = await client.query(
        `SELECT FROM system_admins UNION ALL
         SELECT FROM control_audit_logs WHERE action = 'system_admin.created'`,
      );
      expect(rows.rows).toEqual([]);
    } finally {
      await empty.close();
    }
  });
});

describe('system-admin-reset と system-admin-disable', () => {
  it('いない人、無効な人の再設定は error', async () => {
    const input = newAdmin();
    await expect(resetSystemAdmin(cluster.env, input.loginId)).rejects.toThrow('いません');
    await expect(disableSystemAdmin(cluster.env, input.loginId)).rejects.toThrow('いません');
    await createSystemAdmin(cluster.env, input);
    await disableSystemAdmin(cluster.env, input.loginId);

    await expect(resetSystemAdmin(cluster.env, input.loginId)).rejects.toThrow('無効');
  });

  it('無効済みなら、何も変えず、記録もしない', async () => {
    const input = newAdmin();
    const id = await createSystemAdmin(cluster.env, input);
    await expect(resetSystemAdmin(cluster.env, input.loginId)).resolves.toBe(id);
    await expect(disableSystemAdmin(cluster.env, input.loginId)).resolves.toEqual({
      systemAdminId: id,
      changed: true,
    });
    const before = await state();

    await expect(disableSystemAdmin(cluster.env, input.loginId)).resolves.toEqual({
      systemAdminId: id,
      changed: false,
    });

    expect(await state()).toEqual(before);
    for (const action of ['system_admin.password_link_requested', 'system_admin.disabled']) {
      expect((await auditOf(action)).filter((row) => row['target_id'] === id)).toEqual([
        { ...actor, target_type: 'system_admin', target_id: id, detail: {} },
      ]);
    }
  });
});

describe('ops の操作の記録', () => {
  const common = { actor_type: 'ops', actor_id: null, request_id: expect.any(String) as string };

  it('migrate の結果を記録する', async () => {
    await migrateAll(cluster.env);

    expect((await auditOf('ops.migrated')).at(-1)).toEqual({
      ...common,
      target_type: null,
      target_id: null,
      detail: { migrated: 1, pending: 0, failed: false },
    });
  });

  it('migrate がテナントで失敗した場合も記録する', async () => {
    await tenant.ops.query('CREATE TABLE public.unclassified (id int)');
    try {
      expect((await migrateAll(cluster.env)).failed).toBeDefined();
    } finally {
      await tenant.ops.query('DROP TABLE public.unclassified');
      await migrateAll(cluster.env);
    }

    expect((await auditOf('ops.migrated')).at(-2)).toMatchObject({
      detail: { migrated: 0, pending: 0, failed: true },
    });
  });

  it('記録に失敗しても、結果を返して log に出す', async () => {
    const client = await controlOps(cluster);
    await client.query(
      `ALTER TABLE control_audit_logs ADD CONSTRAINT control_audit_logs_test_ck
       CHECK (action NOT LIKE 'ops.%') NOT VALID`,
    );
    const log = captureLog();
    const env = { ...cluster.env, log: log.log };
    try {
      expect(await migrateAll(env)).toEqual({
        migrated: [tenant.id],
        pending: [],
        unrecorded: true,
      });
      await tenant.ops.query('CREATE TABLE public.unclassified (id int)');
      try {
        expect(await migrateAll(env)).toMatchObject({
          failed: { tenantId: tenant.id },
          unrecorded: true,
        });
      } finally {
        await tenant.ops.query('DROP TABLE public.unclassified');
      }
      expect(await redriveJobs(env, 'control')).toEqual({ count: 0, unrecorded: true });
    } finally {
      await client.query(
        'ALTER TABLE control_audit_logs DROP CONSTRAINT control_audit_logs_test_ck',
      );
      await migrateAll(cluster.env);
    }
    expect(log.entries().filter((entry) => entry['event'] === 'ops_audit_failed')).toHaveLength(3);
  });

  it.each(['control', 'tenant'])('redrive した件数を記録する: %s', async (kind) => {
    const target = kind === 'control' ? 'control' : tenant.id;

    await redriveJobs(cluster.env, target);

    expect((await auditOf('ops.jobs_redriven')).at(-1)).toEqual({
      ...common,
      target_type: 'tenant',
      target_id: kind === 'control' ? null : tenant.id,
      detail: { count: 0 },
    });
  });
});
