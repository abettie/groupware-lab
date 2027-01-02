// 管理者の操作で送るメールの回数の制限を、本物の DB で確かめる
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { tenantJobs } from '../../src/entry/jobs.ts';
import { addUser, fakeHasher, MINUTE, type AuthFixture } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { errorCode, passwordFixture } from '../support/password.ts';
import { newUserInput, signedIn, userApi, userOf, type Admin } from '../support/user-admin.ts';
import { holdUserChangeLock, waitForLockWaiters } from '../support/user-change-lock.ts';

const HOUR = 60 * MINUTE;

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let fixture: AuthFixture;
let admin: Admin;
let api: ReturnType<typeof userApi>;
const { hasher } = fakeHasher();
let day = 0;

beforeAll(async () => {
  const created = await createTestTenants(2, { tenant: tenantJobs });
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
});

// 前のテストの記録を数えないように、テストごとに日をずらす
beforeEach(async () => {
  day += 1;
  fixture = passwordFixture(cluster, { hasher, control: cluster.openControl(4) });
  fixture.clock.advance(day * 24 * HOUR);
  admin = await signedIn(fixture, a, hasher, { roles: ['tenant_admin'] });
  api = userApi(fixture, () => admin);
});

afterAll(() => cluster.close());

const active = () => addUser(a, { hasher });

/** 直近の送信の記録を足す */
const seed = (count: number) =>
  a.ops.query(
    `INSERT INTO audit_logs (occurred_at, actor_type, action, target_type, target_id, request_id)
     SELECT $1, 'system', 'auth.password_link_requested', 'user', uuidv7(), uuidv7()
     FROM generate_series(1, $2)`,
    [fixture.clock.now, count],
  );

const rejected = async (response: Response, retryAfter: number) => {
  expect([response.status, await errorCode(response)]).toEqual([429, 'rate_limited']);
  expect(response.headers.get('retry-after')).toBe(String(retryAfter));
};

const count = async (action: string) =>
  (
    await a.ops.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM audit_logs WHERE action = $1 AND occurred_at = $2',
      [action, fixture.clock.now],
    )
  ).rows[0]?.count;

describe('1 人あたりの上限', () => {
  it('登録、変更、送信の合計で 5 回まで。1 時間後にまた送れる', async () => {
    const created = await userOf(await api.create(newUserInput()));
    const email = `x-${randomUUID()}@test.example`;
    fixture.clock.advance(10 * MINUTE);
    await userOf(await api.update(created.id, { version: 1, email }));
    for (let i = 0; i < 3; i++) expect((await api.sendLink(created.id)).status).toBe(202);

    await rejected(await api.sendLink(created.id), 50 * 60);
    await rejected(
      await api.update(created.id, { version: 2, email: `y-${email}`, displayName: 'x' }),
      50 * 60,
    );
    // メールを送らない変更は、制限を受けない
    expect((await api.update(created.id, { version: 2, displayName: 'x' })).status).toBe(200);
    // ほかの人には送れる
    expect((await api.sendLink((await active()).id)).status).toBe(202);

    fixture.clock.advance(50 * MINUTE - 1000);
    await rejected(await api.sendLink(created.id), 1);
    fixture.clock.advance(1000);
    // 時刻を進めたので、ログインし直す
    admin = await signedIn(fixture, a, hasher, { roles: ['tenant_admin'] });
    expect((await api.sendLink(created.id)).status).toBe(202);
  });

  it('上限の直前に同時に送っても、超えない', async () => {
    const user = await active();
    for (let i = 0; i < 4; i++) await api.sendLink(user.id);
    const holder = await holdUserChangeLock(cluster, a);

    const requests = Promise.all([api.sendLink(user.id), api.sendLink(user.id)]);
    await waitForLockWaiters(holder, 2);
    await holder.query('COMMIT');

    expect((await requests).map((r) => r.status).sort()).toEqual([202, 429]);
    expect(await count('auth.password_link_requested')).toBe(5);
  });
});

describe('上限に達した後の無効化', () => {
  it('人とテナントの両方が上限でも、無効化できる', async () => {
    const user = await active();
    for (let i = 0; i < 5; i++) expect((await api.sendLink(user.id)).status).toBe(202);
    await seed(95);
    await rejected(await api.sendLink(user.id), 3600);
    await rejected(await api.create(newUserInput()), 3600);

    expect((await api.disable(user.id, 1)).status).toBe(200);
  });
});

describe('テナント全体の上限', () => {
  it('100 回で、登録も送信も 429。別のテナントには影響しない', async () => {
    const user = await active();
    await seed(99);
    expect((await api.create(newUserInput())).status).toBe(201);

    const input = newUserInput();
    await rejected(await api.create(input), 3600);
    await rejected(await api.sendLink(user.id), 3600);
    const found = await a.ops.query('SELECT 1 FROM users WHERE login_id = $1', [input.loginId]);
    expect(found.rowCount).toBe(0);

    const other = await signedIn(fixture, b, hasher, { roles: ['tenant_admin'] });
    expect((await api.create(newUserInput(), other)).status).toBe(201);
  });

  it('上限の直前に同時に登録しても、超えない', async () => {
    await seed(99);
    const holder = await holdUserChangeLock(cluster, a);

    const requests = Promise.all([api.create(newUserInput()), api.create(newUserInput())]);
    await waitForLockWaiters(holder, 2);
    await holder.query('COMMIT');

    expect((await requests).map((r) => r.status).sort()).toEqual([201, 429]);
    expect(await count('user.created')).toBe(1);
  });
});
