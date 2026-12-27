// テナントの一覧、作成、停止、再開の API を、本物の DB と createApp + createAuth で確かめる
import { randomUUID } from 'node:crypto';
import type { TenantListOutput, TenantOutput } from '@groupware-lab/contract/tenant';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { controlJobs } from '../../src/entry/jobs.ts';
import { opsPasswordName } from '../../src/platform/secrets/index.ts';
import { addUser, createAuthFixture, fakeHasher, type AuthFixture } from '../support/auth.ts';
import { createTestCluster, type TestCluster } from '../support/cluster.ts';
import { jobRows } from '../support/jobs.ts';
import { errorCode, NEW_PASSWORD } from '../support/password.ts';
import { controlOps } from '../support/system-auth.ts';
import {
  changeStatus,
  controlRows,
  createViaApi,
  systemActor,
  tenantInput,
} from '../support/tenants.ts';

let cluster: TestCluster;
let fixture: AuthFixture;
let actor: Awaited<ReturnType<typeof systemActor>>;
const { hasher } = fakeHasher();

beforeAll(async () => {
  cluster = await createTestCluster({ control: controlJobs });
  // 同時の request が、認証の接続を待ち合わないようにする
  fixture = createAuthFixture(cluster, { hasher, control: cluster.openControl(4) });
  actor = await systemActor(cluster, fixture, hasher);
});

afterAll(() => cluster.close());

const post = (body: unknown) =>
  fixture.send('POST', '/api/system/tenants', { cookie: actor.cookie, body });
const list = async () => {
  const response = await fixture.send('GET', '/api/system/tenants', { cookie: actor.cookie });
  expect(response.status).toBe(200);
  return (await response.json()) as TenantListOutput;
};
const change = (operation: 'suspend' | 'resume', id: string, version: number) =>
  changeStatus(fixture, actor.cookie, operation, id, version);
const failure = async (response: Response) => [response.status, await errorCode(response)];
const auditOf = (targetId: string) =>
  controlRows(
    cluster,
    `SELECT action, actor_type, actor_id, target_type, detail FROM control_audit_logs
     WHERE target_id = $1 ORDER BY id`,
    [targetId],
  );
const by = (action: string, detail: object = {}) => ({
  action,
  actor_type: 'system_admin',
  actor_id: actor.id,
  target_type: 'tenant',
  detail,
});
/** ops の provision を通さずに、利用中にする */
const activate = (id: string) =>
  controlRows(cluster, `UPDATE tenants SET status = 'active' WHERE id = $1`, [id]);

describe('POST /api/system/tenants', () => {
  it('作成待ちで登録し、最初の管理者の情報は返さない', async () => {
    const input = tenantInput();
    const sent = {
      ...input,
      code: ` ${input.code.toUpperCase()} `,
      initialAdmin: { ...input.initialAdmin, loginId: input.initialAdmin.loginId.toUpperCase() },
    };

    const response = await post(sent);

    expect(response.status).toBe(201);
    const created = (await response.json()) as TenantOutput;
    expect(created).toEqual({
      id: expect.any(String) as string,
      code: input.code,
      name: input.name,
      status: 'provisioning',
      createdAt: fixture.clock.now.toISOString(),
      version: 1,
    });
    expect((await list()).items).toContainEqual(created);
    const listed = JSON.stringify(await list());
    for (const value of Object.values(input.initialAdmin)) expect(listed).not.toContain(value);
    expect(
      await controlRows(cluster, 'SELECT initial_admin FROM tenants WHERE id = $1', [created.id]),
    ).toEqual([{ initial_admin: input.initialAdmin }]);
    expect(await auditOf(created.id)).toEqual([
      by('tenant.created', { code: input.code, name: input.name }),
    ]);
    expect(fixture.log.entries()).toContainEqual(
      expect.objectContaining({ event: 'system_tenant_created', targetTenantId: created.id }),
    );
    expect(fixture.log.lines.join()).not.toContain(input.initialAdmin.email);
  });

  it('作成と同じ transaction で、ops の起動を依頼する job を 1 つ登録する。失敗したら残さない', async () => {
    const count = async () => {
      const client = await controlOps(cluster);
      return (await jobRows(client, 'tenant.request_provisioning')).length;
    };
    const before = await count();
    const input = tenantInput();

    await createViaApi(fixture, actor.cookie, input);
    expect(await count()).toBe(before + 1);

    expect(await failure(await post(input))).toEqual([409, 'tenant_code_taken']);
    expect(await count()).toBe(before + 1);
  });

  it('一覧はコードの順', async () => {
    const codes = (await list()).items.map((tenant) => tenant.code);
    for (const code of ['zz-last', 'aa-first']) {
      await createViaApi(fixture, actor.cookie, { ...tenantInput(), code });
    }

    expect((await list()).items.map((tenant) => tenant.code)).toEqual(
      [...codes, 'zz-last', 'aa-first'].sort(),
    );
  });

  it('同じコードは 409。同時の 2 件も 1 件だけ作る', async () => {
    const input = tenantInput();
    const responses = await Promise.all([post(input), post(input)]);

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const again = await post({ ...input, code: input.code.toUpperCase() });
    expect(await failure(again)).toEqual([409, 'tenant_code_taken']);
    expect(
      await controlRows(
        cluster,
        `SELECT count(*)::int AS tenants,
           (SELECT count(*)::int FROM control_audit_logs
            WHERE action = 'tenant.created' AND detail->>'code' = $1) AS logs
         FROM tenants WHERE code = $1`,
        [input.code],
      ),
    ).toEqual([{ tenants: 1, logs: 1 }]);
  });

  it.each([
    'ab',
    'a'.repeat(33),
    '-abc',
    'abc-',
    'ab cd',
    'ab..cd',
    '../etc',
    "a'; DROP TABLE tenants; --",
    'ab_cd',
    'ab"cd',
    'テナント',
  ])('不正なコードは 400: %s', async (code) => {
    const before = (await list()).items.length;

    expect(await failure(await post({ ...tenantInput(), code }))).toEqual([400, 'invalid_request']);
    expect((await list()).items).toHaveLength(before);
  });

  const input = tenantInput();
  const admin = input.initialAdmin;
  it.each([
    ['status', { ...input, status: 'active' }],
    ['id', { ...input, id: randomUUID() }],
    ['initialAdmin の roles', { ...input, initialAdmin: { ...admin, roles: [] } }],
    ['initialAdmin がない', { code: input.code, name: input.name }],
    ['空の名前', { ...input, name: '  ' }],
    ['長い名前', { ...input, name: 'a'.repeat(101) }],
    ['改行のある名前', { ...input, name: 'a\nb' }],
    ['長い氏名', { ...input, initialAdmin: { ...admin, displayName: 'a'.repeat(101) } }],
    ['不正な ログイン ID', { ...input, initialAdmin: { ...admin, loginId: 'a b' } }],
    ['不正なメールアドレス', { ...input, initialAdmin: { ...admin, email: 'a@b,c@d' } }],
    [
      '長いメールアドレス',
      { ...input, initialAdmin: { ...admin, email: `${'a'.repeat(250)}@x.example` } },
    ],
  ])('不正な入力は 400: %s', async (_, body) => {
    expect(await failure(await post(body))).toEqual([400, 'invalid_request']);
  });

  it('ログインしていない人と、テナントの利用者は 401', async () => {
    const response = await fixture.send('POST', '/api/system/tenants', { body: tenantInput() });
    expect(response.status).toBe(401);
    expect((await fixture.send('GET', '/api/system/tenants')).status).toBe(401);

    const tenant = await cluster.addTenant();
    const user = await addUser(tenant, { hasher, roles: ['tenant_admin'] });
    const cookie = await fixture.signIn(user);
    expect((await fixture.send('GET', '/api/system/tenants', { cookie })).status).toBe(401);
  });
});

describe('停止と再開', () => {
  it('状態と version が遷移し、記録と通知用の log を残す', async () => {
    const { id, code, name } = await createViaApi(fixture, actor.cookie);
    await activate(id);

    const suspended = await change('suspend', id, 1);
    expect(suspended.status).toBe(200);
    expect(await suspended.json()).toMatchObject({ id, code, status: 'suspended', version: 2 });
    const resumed = await change('resume', id.toUpperCase(), 2);
    expect(await resumed.json()).toMatchObject({ id, status: 'active', version: 3 });

    expect(await auditOf(id)).toEqual([
      by('tenant.created', { code, name }),
      by('tenant.suspended'),
      by('tenant.resumed'),
    ]);
    for (const event of ['system_tenant_suspended', 'system_tenant_resumed']) {
      expect(fixture.log.entries()).toContainEqual(
        expect.objectContaining({ event, level: 'warn', targetTenantId: id }),
      );
    }
  });

  it('できない操作は、何も変えない', async () => {
    const { id } = await createViaApi(fixture, actor.cookie);
    const state = () =>
      controlRows(
        cluster,
        `SELECT status, version,
           (SELECT count(*) FROM control_audit_logs WHERE target_id = $1) AS logs
         FROM tenants WHERE id = $1`,
        [id],
      );

    // 作成待ちは、停止も再開もできない
    let before = await state();
    expect(await failure(await change('suspend', id, 1))).toEqual([409, 'invalid_state']);
    expect(await failure(await change('resume', id, 1))).toEqual([409, 'invalid_state']);
    expect(await state()).toEqual(before);

    await activate(id);
    before = await state();
    expect(await failure(await change('resume', id, 1))).toEqual([409, 'invalid_state']);
    expect(await failure(await change('suspend', id, 9))).toEqual([409, 'version_conflict']);
    expect(await failure(await change('suspend', randomUUID(), 1))).toEqual([404, 'not_found']);
    expect((await change('suspend', id, 2 ** 31)).status).toBe(400);
    expect((await change('suspend', 'not-a-uuid', 1)).status).toBe(400);
    expect(await state()).toEqual(before);
  });

  it('同時の停止は、1 つだけ成功する', async () => {
    const { id } = await createViaApi(fixture, actor.cookie);
    await activate(id);
    const holder = await cluster.connect({
      user: cluster.env.names.opsUser,
      password: (await cluster.env.secrets.get(opsPasswordName)) ?? '',
      database: cluster.env.names.controlDatabase,
    });
    // 行を lock して、2 件とも UPDATE で待たせてから放す
    await holder.query('BEGIN');
    await holder.query('SELECT FROM tenants WHERE id = $1 FOR UPDATE', [id]);
    const requests = Promise.all([change('suspend', id, 1), change('suspend', id, 1)]);
    try {
      await expect
        .poll(
          async () => {
            const [result] = await controlRows<{ count: number }>(
              cluster,
              `SELECT count(DISTINCT l.pid)::int AS count FROM pg_locks l
               JOIN pg_stat_activity a ON a.pid = l.pid
               WHERE NOT l.granted AND a.datname = current_database()`,
            );
            return result?.count;
          },
          { timeout: 4_000 },
        )
        .toBe(2);
    } finally {
      await holder.query('COMMIT');
    }

    const responses = await requests;

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const rejected = responses.find((response) => response.status === 409) as Response;
    expect(await errorCode(rejected)).toBe('version_conflict');
    const suspended = (await auditOf(id)).filter((row) =>
      Object.values(row).includes('tenant.suspended'),
    );
    expect(suspended).toHaveLength(1);
  });
});

describe('作成待ちのテナント', () => {
  it('ログイン、再設定の申請、リンクの設定は、存在しないテナントと同じ応答', async () => {
    const input = tenantInput();
    await createViaApi(fixture, actor.cookie, input);
    const requests = (tenantCode: string) => [
      fixture.login({ tenantCode, loginId: input.initialAdmin.loginId, password: NEW_PASSWORD }),
      fixture.send('POST', '/api/auth/password/forgot', {
        body: { tenantCode, loginId: input.initialAdmin.loginId },
      }),
      fixture.send('POST', '/api/auth/password/set', {
        body: { tenantCode, token: 'a'.repeat(43), newPassword: NEW_PASSWORD },
      }),
    ];
    const outline = async (tenantCode: string) =>
      Promise.all(
        (await Promise.all(requests(tenantCode))).map(async (response) => {
          const body = (await response.text()).replace(/"requestId":"[^"]+"/, '');
          return [response.status, body];
        }),
      );

    const provisioning = await outline(input.code);

    expect(provisioning.map(([status]) => status)).toEqual([401, 202, 409]);
    expect(provisioning).toEqual(await outline('no-such-tenant'));
  });
});
