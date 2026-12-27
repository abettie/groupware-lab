// 再設定の申請と、リンクの発行を、本物の DB で確かめる
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authTenantJobs, requestPasswordLink } from '../../src/platform/auth/index.ts';
import { defaultAuthLimits } from '../../src/platform/auth/limits.ts';
import { resetThrottleKeys } from '../../src/platform/auth/throttle.ts';
import type { TenantConnections } from '../../src/platform/tenant/index.ts';
import { addUser, MINUTE, newAddress, ORIGIN, type AuthFixture } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { testContext } from '../support/context.ts';
import { snapshot } from '../support/isolation.ts';
import { jobRows } from '../support/jobs.ts';
import {
  auditRows,
  passwordFixture,
  passwordHandlers,
  runPasswordJob,
  tokenIn,
} from '../support/password.ts';

let cluster: TestCluster;
let a: TestTenant;
let suspended: TestTenant;
let controlOps: pg.Client;

beforeAll(async () => {
  const created = await createTestTenants(2, { tenant: authTenantJobs });
  cluster = created;
  [a, suspended] = created.tenants as [TestTenant, TestTenant];
  controlOps = await cluster.ops(cluster.env.names.controlDatabase);
  await controlOps.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [suspended.id]);
});

afterAll(() => cluster.close());

const unknownId = () => `n-${randomUUID()}`;

const forgot = (fixture: AuthFixture, tenantCode: string, loginId: string, ip?: string) =>
  fixture.send('POST', '/api/auth/password/forgot', {
    body: { tenantCode, loginId },
    ...(ip !== undefined && { ip }),
  });

const outline = async (res: Response) => ({
  status: res.status,
  headers: [...res.headers],
  body: await res.text(),
});

const resetJobs = async () =>
  (await jobRows(a.ops, 'auth.password_reset')).map((job) => job.data?.data);

const requested = async () =>
  (
    await a.ops.query<{ target_id: string | null; actor_type: string }>(
      `SELECT target_id, actor_type FROM audit_logs
       WHERE action = 'auth.password_reset_requested'`,
    )
  ).rows;

describe('POST /api/auth/password/forgot', () => {
  it('テナントとユーザーの有無によらず、同じ応答にする', async () => {
    const fixture = passwordFixture(cluster);
    const user = await addUser(a);
    const disabled = await addUser(a, { disabled: true });
    const before = (await requested()).length;

    const responses = [];
    for (const [code, loginId] of [
      [a.code, user.loginId],
      [a.code, unknownId()],
      [a.code, disabled.loginId],
      ['no-such-tenant', user.loginId],
      [suspended.code, user.loginId],
    ] as const) {
      responses.push(await outline(await forgot(fixture, code, loginId)));
    }

    expect(responses[0]).toMatchObject({ status: 202, body: '{}' });
    for (const response of responses) expect(response).toEqual(responses[0]);
    // API はユーザーを探さない
    const rows = (await requested()).slice(before);
    expect(rows).toEqual(Array(3).fill({ target_id: null, actor_type: 'anonymous' }));
    expect(await resetJobs()).toContainEqual({ loginId: user.loginId });
    expect(await jobRows(suspended.ops, 'auth.password_reset')).toEqual([]);
  });

  it('応答は、最低の時間を待つ。失敗した場合も同じ', async () => {
    const broken: TenantConnections = {
      open: () => Promise.reject(new Error('broken')),
      close: () => Promise.resolve(),
    };
    const { minResponseMs } = defaultAuthLimits.passwordReset;
    const cases = [
      { fixture: passwordFixture(cluster, { limits: {} }), code: a.code, status: 202 },
      { fixture: passwordFixture(cluster, { limits: {} }), code: 'no-such-tenant', status: 202 },
      {
        fixture: passwordFixture(cluster, { limits: {}, connections: broken }),
        code: a.code,
        status: 500,
      },
    ];

    for (const { fixture, code, status } of cases) {
      const startedAt = performance.now();
      const res = await forgot(fixture, code, unknownId());

      expect(res.status).toBe(status);
      // timer の誤差の分だけ余裕を持つ
      expect(performance.now() - startedAt).toBeGreaterThanOrEqual(minResponseMs - 5);
    }
  });

  it('ID の組は 1 時間に 3 回まで。存在しない値も同じで、期間が過ぎると申請できる', async () => {
    const fixture = passwordFixture(cluster);
    const user = await addUser(a);

    for (const [code, loginId] of [
      [a.code, user.loginId],
      ['no-such-tenant', unknownId()],
    ] as const) {
      for (let i = 0; i < 3; i++) {
        expect((await forgot(fixture, code, loginId)).status).toBe(202);
      }
      const before = await snapshot(a.ops);
      fixture.clock.advance(10 * MINUTE);
      for (let i = 0; i < 2; i++) {
        const blocked = await forgot(fixture, code, loginId);
        expect(blocked.status).toBe(429);
        // 超えた試行では、期限が延びない
        expect(blocked.headers.get('retry-after')).toBe(String(50 * 60));
      }
      expect(await snapshot(a.ops)).toBe(before);
      fixture.clock.advance(50 * MINUTE);
      expect((await forgot(fixture, code, loginId)).status).toBe(202);
    }
    // ログインの制限とは別に数える
    expect((await fixture.login(user)).status).toBe(204);
  });

  it('接続元は 1 時間に 20 回まで。超えた後は、ID の組を数えない', async () => {
    const fixture = passwordFixture(cluster);
    const ip = newAddress();
    for (let i = 0; i < 20; i++) {
      expect((await forgot(fixture, 'no-such-tenant', unknownId(), ip)).status).toBe(202);
    }
    const loginId = unknownId();

    expect((await forgot(fixture, a.code, loginId, ip)).status).toBe(429);

    const keys = resetThrottleKeys({ tenantCode: a.code, loginId }, ip);
    const { rowCount } = await controlOps.query(
      'SELECT 1 FROM auth_throttles WHERE key_hash = $1',
      [keys.loginId],
    );
    expect(rowCount).toBe(0);
  });

  it('接続元の制限は覚えて、期限までは共通 DB に触れない', async () => {
    let used = 0;
    const loginControl = new Proxy(cluster.control, {
      get(target, property) {
        used += 1;
        return Reflect.get(target, property) as unknown;
      },
    });
    const fixture = passwordFixture(cluster, { loginControl });
    const user = await addUser(a);
    const ip = newAddress();
    const request = () => forgot(fixture, 'no-such-tenant', unknownId(), ip);
    for (let i = 0; i < 20; i++) await request();
    expect((await request()).status).toBe(429);
    used = 0;

    fixture.clock.advance(10 * MINUTE);
    for (let i = 0; i < 3; i++) {
      const blocked = await request();
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('retry-after')).toBe(String(50 * 60));
    }

    expect(used).toBe(0);
    // 申請の制限は、同じ接続元のログインに影響しない
    expect((await fixture.login(user, { ip })).status).toBe(204);
    fixture.clock.advance(50 * MINUTE);
    expect((await request()).status).toBe(202);
  });
});

describe('リンクの発行', () => {
  const run = (handler: (typeof authTenantJobs)[number], data: unknown) =>
    runPasswordJob(cluster, a, handler, data, new Date('2026-06-01T00:00:00.000Z'));

  it.each([
    ['reset', false, '2026年6月1日 10:00', 'パスワードの再設定のご案内'],
    ['initial', true, '2026年6月4日 9:00', 'パスワードの設定のご案内'],
  ])('%s のメールを 1 通送り、token は hash だけを保存する', async (...expected) => {
    const [purpose, invited, deadline, subject] = expected;
    const user = await addUser(a, { invited });

    const sent = await run(passwordHandlers.resetHandler, { loginId: user.loginId });

    expect(sent).toHaveLength(1);
    const [message] = sent;
    expect(message).toMatchObject({ to: `${user.loginId}@test.example`, subject });
    expect(message?.text).toContain(
      `https://groupware.example.com/password/set#tenant=${a.code}&token=`,
    );
    expect(message?.text).toContain(deadline);
    // ログイン ID は、本人がまだ知らない初回のメールだけに書く
    expect(message?.text.includes(`ログイン ID: ${user.loginId}\n`)).toBe(invited);
    expect(message?.text.includes(user.loginId)).toBe(invited);
    expect(message?.text).not.toContain(ORIGIN);
    const token = tokenIn(message?.text ?? '');
    const { rows } = await a.ops.query<{ purpose: string; text: string }>(
      'SELECT purpose, t::text AS text FROM user_tokens t WHERE user_id = $1',
      [user.id],
    );
    expect(rows.map((row) => row.purpose)).toEqual([purpose]);
    expect(rows[0]?.text).not.toContain(token);
    expect(await auditRows(a.ops, user.id)).toEqual([
      { action: 'auth.password_link_issued', actor_type: 'system', detail: { purpose } },
    ]);
  });

  it('いないユーザーと無効なユーザーには、何もしない', async () => {
    const disabled = await addUser(a, { disabled: true });
    const before = await snapshot(a.ops);

    expect(await run(passwordHandlers.resetHandler, { loginId: unknownId() })).toEqual([]);
    expect(await run(passwordHandlers.resetHandler, { loginId: disabled.loginId })).toEqual([]);
    expect(await run(passwordHandlers.linkHandler, { userId: disabled.id })).toEqual([]);
    const changedAt = '2026-06-01T00:00:00.000Z';
    expect(await run(passwordHandlers.changedHandler, { userId: disabled.id, changedAt })).toEqual(
      [],
    );
    expect(await snapshot(a.ops)).toBe(before);
  });

  it('別のテナントだけにいるログイン ID には、何もしない', async () => {
    const other = await cluster.addTenant();
    const user = await addUser(other);
    const before = [await snapshot(a.ops), await snapshot(other.ops)];

    expect(await run(passwordHandlers.resetHandler, { loginId: user.loginId })).toEqual([]);

    expect([await snapshot(a.ops), await snapshot(other.ops)]).toEqual(before);
  });

  it('変更の知らせは、日時と案内を送る', async () => {
    const user = await addUser(a);

    const [message] = await run(passwordHandlers.changedHandler, {
      userId: user.id,
      changedAt: '2026-06-01T00:00:00.000Z',
    });

    expect(message?.text).toContain('2026年6月1日 9:00');
    expect(message?.text).toContain('https://groupware.example.com/password/forgot');
  });

  it('requestPasswordLink は、業務の transaction で job を登録する', async () => {
    const user = await addUser(a);
    const ctx = await cluster.connections.open(a.id, testContext());

    await ctx.db.transaction((tx) => requestPasswordLink(ctx, tx, user.id));

    const jobs = await jobRows(a.ops, 'auth.password_link');
    expect(jobs.map((job) => job.data?.data)).toContainEqual({ userId: user.id });
  });
});
