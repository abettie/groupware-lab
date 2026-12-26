// 総当たり、妨害、有無の推測、hash の計算の上限
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultAuthLimits } from '../../src/platform/auth/limits.ts';
import { throttleKeys } from '../../src/platform/auth/throttle.ts';
import { TenantUnavailableError } from '../../src/platform/tenant/index.ts';
import {
  addUser,
  createAuthFixture,
  fakeHasher,
  MINUTE,
  newAddress,
  PASSWORD,
  type AuthFixture,
  type TestUser,
} from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let suspended: TestTenant;
let controlOps: pg.Client;
const fake = fakeHasher();

beforeAll(async () => {
  const created = await createTestTenants(3);
  cluster = created;
  [a, b, suspended] = created.tenants as [TestTenant, TestTenant, TestTenant];
  controlOps = await cluster.ops(cluster.env.names.controlDatabase);
  await controlOps.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [suspended.id]);
});

afterAll(() => cluster.close());

const setup = (options: Parameters<typeof createAuthFixture>[1] = {}) =>
  createAuthFixture(cluster, { hasher: fake.hasher, ...options });

const user = (tenant: TestTenant, options: Parameters<typeof addUser>[1] = {}) =>
  addUser(tenant, { hasher: fake.hasher, ...options });

const wrong = (target: TestUser) => ({ ...target, password: 'wrong password value' });

const unknown = () => ({ tenantCode: a.code, loginId: `n-${randomUUID()}`, password: PASSWORD });

/** 応答のうち、requestId のほかのすべて */
async function outline(res: Response) {
  const text = await res.text();
  const body = text === '' ? null : (JSON.parse(text) as { error: { requestId?: string } });
  if (body) delete body.error.requestId;
  return { status: res.status, headers: [...res.headers], body };
}

const statuses = async (fixture: AuthFixture, targets: Partial<TestUser>[], ip?: string) => {
  const result: number[] = [];
  for (const target of targets) {
    result.push((await fixture.login(target, ip === undefined ? {} : { ip })).status);
  }
  return result;
};

const times = <T>(count: number, value: T) => Array<T>(count).fill(value);

const throttleRows = async (target: { tenantCode: string; loginId: string }) =>
  (
    await controlOps.query<{ attempt_count: number; blocked_until: Date | null }>(
      'SELECT attempt_count, blocked_until FROM auth_throttles WHERE key_hash = $1',
      [throttleKeys(target, null).loginId],
    )
  ).rows;

const blockedLogs = async (tenant: TestTenant, userId: string) =>
  (
    await tenant.ops.query<{ detail: unknown }>(
      `SELECT detail FROM audit_logs WHERE action = 'auth.login_blocked' AND target_id = $1
       ORDER BY id`,
      [userId],
    )
  ).rows.map((row) => row.detail);

describe('ログイン ID の制限', () => {
  it('5 回の失敗の後は 429、1 分後に正しいパスワードで成功する', async () => {
    const fixture = setup();
    const target = await user(a);
    expect(await statuses(fixture, times(5, wrong(target)))).toEqual(times(5, 401));
    const verified = fake.calls.verify;

    const blocked = await fixture.login(target);

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('60');
    expect(blocked.headers.get('set-cookie')).toBeNull();
    // 制限中は計算しない
    expect(fake.calls.verify).toBe(verified);
    fixture.clock.advance(MINUTE);
    expect((await fixture.login(target)).status).toBe(204);
    expect(await throttleRows(target)).toEqual([]);
  });

  it('1、2、4、8、15、15 分と延び、開始だけを監査ログに残す', async () => {
    const fixture = setup();
    const target = await user(a);
    await statuses(fixture, times(5, wrong(target)));

    for (const minutes of [1, 2, 4, 8, 15, 15]) {
      const blocked = await fixture.login(wrong(target));
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('retry-after')).toBe(String(minutes * 60));
      fixture.clock.advance(minutes * MINUTE);
      expect((await fixture.login(wrong(target))).status).toBe(401);
    }

    expect(await blockedLogs(a, target.id)).toEqual(
      [1, 2, 4, 8, 15, 15, 15].map((minutes) => ({ seconds: minutes * 60 })),
    );
  });

  it('同時に 20 件送っても、検証するのは 5 件まで', async () => {
    const fixture = setup();
    const target = await user(a);
    const before = fake.calls.verify;

    const results = await Promise.all(
      times(20, wrong(target)).map(async (t) => (await fixture.login(t)).status),
    );

    expect(fake.calls.verify - before).toBe(5);
    expect(results.filter((status) => status === 401)).toHaveLength(5);
    expect(results.filter((status) => status === 429)).toHaveLength(15);
    expect(await blockedLogs(a, target.id)).toHaveLength(1);
  });

  it('存在しないテナントと ID も、同じ回数で同じ応答になる', async () => {
    const fixture = setup();
    const real = await user(a);
    const targets = [
      wrong(real),
      unknown(),
      { ...unknown(), tenantCode: 'no-such-tenant' },
      { ...unknown(), tenantCode: suspended.code },
    ];

    const results = [];
    for (const target of targets) {
      const responses = [];
      for (let i = 0; i < 7; i++) responses.push(await outline(await fixture.login(target)));
      results.push(responses);
    }

    for (const result of results) expect(result).toEqual(results[0]);
    expect(results[0]?.map((r) => r.status)).toEqual([...times(5, 401), 429, 429]);
  });

  it('制限中の試行で期限は延びず、session と、ほかのアカウントに影響しない', async () => {
    const fixture = setup();
    const loginId = `victim-${randomUUID()}`;
    const victim = await user(a, { loginId });
    const sameIdElsewhere = await user(b, { loginId });
    const other = await user(a);
    const cookie = await fixture.signIn(victim);
    await statuses(fixture, times(5, wrong(victim)));
    const before = await throttleRows(victim);

    fixture.clock.advance(MINUTE / 2);
    for (let i = 0; i < 10; i++) {
      const res = await fixture.login(wrong(victim));
      expect(res.headers.get('retry-after')).toBe('30');
    }

    expect(await throttleRows(victim)).toEqual(before);
    expect((await fixture.send('GET', '/api/me', { cookie })).status).toBe(200);
    expect((await fixture.login(sameIdElsewhere)).status).toBe(204);
    expect((await fixture.login(other)).status).toBe(204);
  });
});

describe('接続元の制限', () => {
  it('多数のアカウントを試すと 101 回目から 429、別の IP は使える', async () => {
    const fixture = setup();
    const ip = newAddress();
    const targets = Array.from({ length: 100 }, unknown);
    expect(await statuses(fixture, targets, ip)).toEqual(times(100, 401));
    const target = unknown();
    const verified = fake.calls.verify;

    const blocked = await fixture.login(target, { ip });
    const again = await fixture.login(unknown(), { ip });

    expect([blocked.status, again.status]).toEqual([429, 429]);
    expect(blocked.headers.get('retry-after')).toBe('900');
    expect(fake.calls.verify).toBe(verified);
    // 接続元の制限中は、他人のログイン ID の回数を増やさない
    expect(await throttleRows(target)).toEqual([]);
    expect((await fixture.login(unknown())).status).toBe(401);
    const warnings = fixture.log.entries().filter((entry) => entry['event'] === 'login_ip_blocked');
    expect(warnings).toHaveLength(1);
    fixture.clock.advance(15 * MINUTE);
    expect((await fixture.login(unknown(), { ip })).status).toBe(401);
  });

  it('成功しても、接続元の回数は 1 回分しか戻らない', async () => {
    const fixture = setup();
    const own = await user(a);
    const ip = newAddress();
    await statuses(fixture, Array.from({ length: 99 }, unknown), ip);

    // 成功は数に残らないので、何回でもできる
    expect(await statuses(fixture, [own, own, own], ip)).toEqual([204, 204, 204]);

    expect(await statuses(fixture, [unknown(), unknown()], ip)).toEqual([401, 429]);
    expect((await fixture.login(own, { ip })).status).toBe(429);
  });

  it('IPv6 は /64 でまとめて数える', async () => {
    const fixture = setup({
      limits: { ip: { maxAttempts: 2, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE } },
    });
    const login = async (ip: string) => (await fixture.login(unknown(), { ip })).status;

    expect([await login('2001:db8:1:1::1'), await login('2001:db8:1:1::2')]).toEqual([401, 401]);
    expect(await login('2001:db8:1:1:ffff::3')).toBe(429);
    expect(await login('2001:db8:1:2::1')).toBe(401);
  });

  it('X-Forwarded-For の左に何を足しても、数える接続元は変わらない', async () => {
    const fixture = setup({
      trustedProxyHops: 2,
      limits: { ip: { maxAttempts: 2, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE } },
    });
    const client = newAddress();
    const login = async (forged: string) =>
      (await fixture.login(unknown(), { ip: `${forged}${client}, 192.0.2.200` })).status;

    expect(await login('')).toBe(401);
    expect(await login('203.0.113.1, ')).toBe(401);
    expect(await login('203.0.113.2, unknown, ')).toBe(429);
  });
});

describe('接続元ごとの、DB より前の制限', () => {
  /** 共通 DB を使ったことを数える */
  function watchedControl() {
    const used = { count: 0 };
    const control = new Proxy(cluster.control, {
      get(target, property) {
        used.count += 1;
        return Reflect.get(target, property) as unknown;
      },
    });
    return { control, used };
  }
  const ipLimit = (maxAttempts: number) => ({
    maxAttempts,
    windowMs: 15 * MINUTE,
    blockMs: 15 * MINUTE,
  });

  it('制限中の接続元が並列で送り続けても、DB を使わず、ほかの接続元はログインできる', async () => {
    const { control, used } = watchedControl();
    const fixture = setup({ control, limits: { ip: ipLimit(2) } });
    const ip = newAddress();
    expect(await statuses(fixture, [unknown(), unknown(), unknown()], ip)).toEqual([401, 401, 429]);
    const flood = () =>
      Array.from({ length: 40 }, async () => (await fixture.login(unknown(), { ip })).status);
    used.count = 0;

    expect(await Promise.all(flood())).toEqual(times(40, 429));
    expect(used.count).toBe(0);

    const target = await user(a);
    const [blocked, other] = await Promise.all([Promise.all(flood()), fixture.login(target)]);
    expect(other.status).toBe(204);
    expect(blocked).toEqual(times(40, 429));
  });

  it('同じ接続元の処理中は 8 件まで。9 件目は 429 で、終われば通る', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const fixture = setup({ hasher: fakeHasher(() => gate).hasher });
    const ip = newAddress();
    const targets = Array.from({ length: 8 }, unknown);
    const running = targets.map((target) => fixture.login(target, { ip }));
    const other = unknown();
    let elsewhere: Promise<Response>;
    try {
      await vi.waitFor(async () => {
        for (const target of targets) expect(await throttleRows(target)).toHaveLength(1);
      });

      const ninth = unknown();
      const rejected = await fixture.login(ninth, { ip });
      expect(rejected.status).toBe(429);
      expect(rejected.headers.get('retry-after')).toBe('5');
      expect(await throttleRows(ninth)).toEqual([]);
      const rejections = fixture.log
        .entries()
        .filter((entry) => entry['event'] === 'login_rejected');
      expect(rejections.map((entry) => entry['limit'])).toEqual(['source']);
      elsewhere = fixture.login(other);
      await vi.waitFor(async () => {
        expect(await throttleRows(other)).toHaveLength(1);
      });
    } finally {
      open();
    }

    const results = await Promise.all([...running, elsewhere]);
    expect(results.map((res) => res.status)).toEqual(times(9, 401));
    expect((await fixture.login(unknown(), { ip })).status).toBe(401);
  });

  it('例外で終わっても、処理中の数は戻る', async () => {
    const flaky = fakeHasher(() => Promise.reject(new Error('broken')));
    const fixture = setup({
      hasher: flaky.hasher,
      limits: { source: { maxConcurrent: 1, maxRemembered: 10 } },
    });

    expect(await statuses(fixture, [unknown(), unknown()], newAddress())).toEqual([500, 500]);
  });

  it('覚えた制限は期限まで。過ぎたら DB で判断し直す', async () => {
    const { control, used } = watchedControl();
    const fixture = setup({ control, limits: { ip: ipLimit(1) } });
    const ip = newAddress();
    expect(await statuses(fixture, [unknown(), unknown()], ip)).toEqual([401, 429]);
    fixture.clock.advance(5 * MINUTE);
    used.count = 0;

    const blocked = await fixture.login(unknown(), { ip });

    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('retry-after')).toBe('600');
    expect(used.count).toBe(0);
    fixture.clock.advance(10 * MINUTE);
    expect((await fixture.login(unknown(), { ip })).status).toBe(401);
    expect(used.count).toBeGreaterThan(0);
  });

  it('覚える件数を超えたら古いものから忘れ、DB で判断し直す', async () => {
    const { control, used } = watchedControl();
    const fixture = setup({
      control,
      limits: { ip: ipLimit(1), source: { maxConcurrent: 8, maxRemembered: 1 } },
    });
    const [first, second] = [newAddress(), newAddress()];
    for (const ip of [first, second]) await statuses(fixture, [unknown(), unknown()], ip);
    const attempt = async (ip: string) => {
      used.count = 0;
      const { status } = await fixture.login(unknown(), { ip });
      return { status, usedDb: used.count > 0 };
    };

    expect(await attempt(second)).toEqual({ status: 429, usedDb: false });
    expect(await attempt(first)).toEqual({ status: 429, usedDb: true });
  });
});

describe('共通 DB の接続の分離', () => {
  /** 接続を借りたまま、done まで返さない */
  async function occupy(control: TestCluster['control']) {
    let release: () => void = () => undefined;
    let borrowed: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const started = new Promise<void>((resolve) => (borrowed = resolve));
    const done = control.transaction(async () => {
      borrowed();
      await held;
    });
    await started;
    return async () => {
      release();
      await done;
    };
  }
  const unavailable = async (res: Response) => ({
    status: res.status,
    code: ((await res.json()) as { error: { code: string } }).error.code,
  });
  const expected = { status: 503, code: 'unavailable' };

  it('ログイン用の接続が埋まっても、ログイン済みの request は通る。待ちの時間切れは 503', async () => {
    const loginControl = cluster.openControl(1);
    const fixture = setup({ loginControl });
    const target = await user(a);
    const cookie = await fixture.signIn(target);
    const release = await occupy(loginControl);
    try {
      const waiting = fixture.login(target);
      expect((await fixture.send('GET', '/api/me', { cookie })).status).toBe(200);
      expect(await unavailable(await waiting)).toEqual(expected);
    } finally {
      await release();
    }
  }, 15_000);

  it('session 用の接続が埋まった場合の時間切れも 503', async () => {
    const control = cluster.openControl(1);
    const fixture = setup({ control, loginControl: cluster.control });
    const cookie = await fixture.signIn(await user(a));
    const release = await occupy(control);
    try {
      const res = await fixture.send('GET', '/api/me', { cookie });
      expect(await unavailable(res)).toEqual(expected);
    } finally {
      await release();
    }
  }, 15_000);

  it('ログインは、回数と session の処理に session 用の接続を使わない', async () => {
    let used = 0;
    const control = new Proxy(cluster.control, {
      get(target, property) {
        used += 1;
        return Reflect.get(target, property) as unknown;
      },
    });
    const fixture = setup({ control, loginControl: cluster.control });
    const target = await user(a);

    expect((await fixture.login(target)).status).toBe(204);
    expect((await fixture.login(wrong(target))).status).toBe(401);
    expect(used).toBe(0);
  });
});

describe('session の数の上限', () => {
  const me = async (fixture: AuthFixture, cookie: string) =>
    (await fixture.send('GET', '/api/me', { cookie })).status;

  it('21 回目のログインで、同じ人の一番古い session だけを消す', async () => {
    const fixture = setup();
    const id = randomUUID();
    const target = await user(a, { id });
    const sameIdElsewhere = await user(b, { id });
    const others = [
      await fixture.signIn(sameIdElsewhere),
      await fixture.signIn(await user(a)),
    ] as const;

    const cookies: string[] = [];
    for (let i = 0; i < 21; i++) {
      fixture.clock.advance(1000);
      cookies.push(await fixture.signIn(target));
    }

    const results = await Promise.all(cookies.map((cookie) => me(fixture, cookie)));
    expect(results).toEqual([401, ...times(20, 200)]);
    expect(await Promise.all(others.map((cookie) => me(fixture, cookie)))).toEqual([200, 200]);
  });

  it('作成の時刻が同じでも、今作った session は消さない', async () => {
    const fixture = setup({
      limits: { session: { ...defaultAuthLimits.session, maxPerUser: 1 } },
    });
    const target = await user(a);

    for (let i = 0; i < 5; i++) {
      expect(await me(fixture, await fixture.signIn(target))).toBe(200);
    }
  });
});

describe('有無の推測', () => {
  it('失敗の理由によらず、同じ応答で、1 回ずつ検証する', async () => {
    const fixture = setup();
    const disabled = await user(a, { disabled: true });
    const cases = {
      テナントなし: { ...unknown(), tenantCode: 'no-such-tenant' },
      'ID なし': unknown(),
      パスワード違い: wrong(await user(a)),
      無効: disabled,
      招待中: await user(a, { invited: true }),
      停止中: await user(suspended),
    };

    const results = [];
    for (const [name, target] of Object.entries(cases)) {
      const before = fake.calls.verify;
      const result = await outline(await fixture.login(target));
      results.push({ name, verified: fake.calls.verify - before, ...result });
    }

    const [first] = results;
    expect(first).toMatchObject({ status: 401, body: { error: { code: 'invalid_credentials' } } });
    for (const result of results) expect(result).toEqual({ ...first, name: result.name });
    expect(first?.verified).toBe(1);
    const logged = await a.ops.query<{ detail: unknown }>(
      'SELECT detail FROM audit_logs WHERE target_id = $1',
      [disabled.id],
    );
    expect(logged.rows).toEqual([{ detail: { reason: 'user_disabled' } }]);
    expect(fixture.log.lines.join()).not.toContain('no-such-tenant');
  });

  it('検索の直後に停止した場合も、同じ応答になる', async () => {
    const fixture = setup({
      connections: {
        open: () => Promise.reject(new TenantUnavailableError('suspended')),
        close: () => Promise.resolve(),
      },
    });
    const before = fake.calls.verify;

    const res = await fixture.login(await user(a));

    expect(await outline(res)).toMatchObject({
      status: 401,
      body: { error: { code: 'invalid_credentials' } },
    });
    expect(fake.calls.verify - before).toBe(1);
  });
});

describe('hash の計算の上限', () => {
  it('同時の実行は上限まで。待ちが満杯なら 503 で、回数を数えない', async () => {
    let active = 0;
    let max = 0;
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const gated = fakeHasher(async () => {
      active += 1;
      max = Math.max(max, active);
      await gate;
      active -= 1;
    });
    const fixture = setup({
      hasher: gated.hasher,
      limits: { hash: { concurrency: 1, maxWaiting: 1 } },
    });
    const [first, second, third] = [unknown(), unknown(), unknown()];
    const running = [fixture.login(first), fixture.login(second)];
    // 2 件とも枠を取り、1 件目が計算を始めるまで待つ
    await vi.waitFor(async () => {
      expect(gated.calls.verify).toBe(1);
      expect(await throttleRows(second)).toHaveLength(1);
    });

    const busy = await fixture.login(third);

    expect(busy.status).toBe(503);
    expect(busy.headers.get('retry-after')).toBe('5');
    expect(await throttleRows(third)).toEqual([]);
    open();
    expect((await Promise.all(running)).map((res) => res.status)).toEqual([401, 401]);
    expect(max).toBe(1);
    expect((await fixture.login(third)).status).toBe(401);
  });

  it('検証の後の書き込みが止まっていても、枠は埋まらない', async () => {
    const fixture = setup({ limits: { hash: { concurrency: 1, maxWaiting: 0 } } });
    const target = await user(a);
    let stalled: Promise<Response>;
    await a.ops.query('BEGIN');
    try {
      // 監査ログの書き込みを、lock を外すまで止める
      await a.ops.query('LOCK TABLE audit_logs IN EXCLUSIVE MODE');
      stalled = fixture.login(target);
      await vi.waitFor(async () => {
        const waiting = await a.ops.query(
          `SELECT 1 FROM pg_locks WHERE relation = 'audit_logs'::regclass AND NOT granted`,
        );
        expect(waiting.rows).toHaveLength(1);
      });

      // テナントに書き込まない login は、止まらずに終わる
      const other = await fixture.login({ ...unknown(), tenantCode: 'no-such-tenant' });

      expect(other.status).toBe(401);
    } finally {
      await a.ops.query('ROLLBACK');
    }
    expect((await stalled).status).toBe(204);
  });

  it('計算が失敗した後も、枠は戻る', async () => {
    let broken = true;
    const flaky = fakeHasher(() =>
      broken ? Promise.reject(new Error('broken')) : Promise.resolve(),
    );
    const fixture = setup({
      hasher: flaky.hasher,
      limits: { hash: { concurrency: 1, maxWaiting: 0 } },
    });

    expect((await fixture.login(unknown())).status).toBe(500);
    expect((await fixture.login(unknown())).status).toBe(500);
    broken = false;

    expect((await fixture.login(unknown())).status).toBe(401);
  });
});
