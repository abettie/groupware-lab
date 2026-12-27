// システム管理者のログイン、session、パスワードの設定を、本物の DB と createApp + createAuth で確かめる
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiRoutes } from '../../src/entry/routes.ts';
import { authControlJobs } from '../../src/platform/auth/index.ts';
import { runControlJob } from '../../src/platform/jobs/run.ts';
import {
  createSystemAdmin,
  disableSystemAdmin,
  resetSystemAdmin,
} from '../../src/platform/ops/index.ts';
import { controlPasswordName, opsPasswordName } from '../../src/platform/secrets/index.ts';
import { createPublicContext } from '../../src/platform/tenant/index.ts';
import {
  addUser,
  createAuthFixture,
  fakeHasher,
  MINUTE,
  PASSWORD,
  type AuthFixture,
} from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { silentLog } from '../support/context.ts';
import { codeOf } from '../support/errors.ts';
import { createTestEvents, createTestMailer } from '../support/jobs.ts';
import { errorCode, NEW_PASSWORD } from '../support/password.ts';
import {
  addSystemAdmin,
  controlOps,
  newLoginId,
  runSystemJob,
  systemLogin,
  systemSignIn,
  systemTokenIn,
} from '../support/system-auth.ts';

const HOUR = 60 * MINUTE;

let cluster: TestCluster;
let tenant: TestTenant;
let fixture: AuthFixture;
const { hasher, calls } = fakeHasher();

beforeAll(async () => {
  const created = await createTestTenants(1, { control: authControlJobs });
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
  fixture = createAuthFixture(cluster, { hasher });
});

afterAll(() => cluster.close());

const query = async <T extends object>(statement: string, values: unknown[] = []) =>
  (await (await controlOps(cluster)).query<T>(statement, values)).rows;

const auditOf = (targetId: string) =>
  query<{ action: string; actor_type: string; actor_id: string | null; detail: unknown }>(
    `SELECT action, actor_type, actor_id, detail FROM control_audit_logs
     WHERE target_id = $1 ORDER BY id`,
    [targetId],
  );

const me = (cookie: string) => fixture.send('GET', '/api/system/me', { cookie });
const statusOf = async (cookie: string) => (await me(cookie)).status;

const setPassword = (token: string, newPassword = NEW_PASSWORD) =>
  fixture.send('POST', '/api/system/auth/password/set', { body: { token, newPassword } });

/** 使えないリンクは、理由によらず同じ code */
async function expectInvalidLink(token: string) {
  const response = await setPassword(token);
  expect([response.status, await errorCode(response)]).toEqual([409, 'password_link_invalid']);
}

/** ops で作成して、worker の処理でリンクを発行する */
async function invite() {
  const loginId = newLoginId();
  const id = await createSystemAdmin(cluster.env, { loginId, email: `${loginId}@test.example` });
  const sent = await runSystemJob(cluster, 'system_auth.password_link', id, fixture.clock.now);
  return { id, loginId, sent, token: systemTokenIn(sent[0]?.text ?? '') };
}

async function resend(admin: { id: string; loginId: string }) {
  await resetSystemAdmin(cluster.env, admin.loginId);
  return runSystemJob(cluster, 'system_auth.password_link', admin.id, fixture.clock.now);
}

describe('作成からログアウトまで', () => {
  it('メールのリンクで設定して、ログインできる', async () => {
    const { id, loginId, sent, token } = await invite();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: `${loginId}@test.example`,
      subject: 'システム管理者のパスワードの設定のご案内',
    });
    expect(sent[0]?.text).toContain(`ログイン ID: ${loginId}`);
    expect(sent[0]?.text).toContain(
      `https://groupware.example.com/system/password/set#token=${token}\n`,
    );
    expect((await setPassword(token)).status).toBe(204);

    const changed = await runSystemJob(
      cluster,
      'system_auth.password_changed',
      id,
      fixture.clock.now,
    );
    expect(changed[0]?.text).toContain('運用者に連絡してください');
    expect(changed[0]?.text).not.toContain('http');

    const response = await systemLogin(fixture, { loginId, password: NEW_PASSWORD });
    const setCookie = response.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(
      /^__Host-system-session=[A-Za-z0-9_-]{43}; Max-Age=28800; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    const cookie = setCookie.split(';')[0] ?? '';
    expect(await (await me(cookie)).json()).toEqual({ loginId });

    const loggedOut = await fixture.send('POST', '/api/system/auth/logout', { cookie });
    expect(loggedOut.status).toBe(204);
    expect(await statusOf(cookie)).toBe(401);

    const anonymous = { actor_type: 'anonymous', actor_id: null };
    expect(await auditOf(id)).toEqual([
      {
        action: 'system_admin.created',
        actor_type: 'ops',
        actor_id: null,
        detail: expect.anything() as unknown,
      },
      {
        action: 'system_auth.password_link_issued',
        actor_type: 'system',
        actor_id: null,
        detail: { purpose: 'initial' },
      },
      { action: 'system_auth.password_set', ...anonymous, detail: { purpose: 'initial' } },
      { action: 'system_auth.login_succeeded', ...anonymous, detail: {} },
      { action: 'system_auth.logged_out', actor_type: 'system_admin', actor_id: id, detail: {} },
    ]);
    const written = JSON.stringify(await auditOf(id)) + fixture.log.lines.join();
    expect(written).not.toContain(NEW_PASSWORD);
    expect(written).not.toContain(token);
  });
});

describe('設定のリンク', () => {
  it('1 回だけ使える', async () => {
    const { token } = await invite();

    expect((await setPassword(token)).status).toBe(204);

    await expectInvalidLink(token);
  });

  it('同じリンクで同時に設定すると、成功は 1 つ', async () => {
    const { id, token } = await invite();

    const responses = await Promise.all([setPassword(token), setPassword(token)]);

    expect(responses.map((response) => response.status).sort()).toEqual([204, 409]);
    const set = (await auditOf(id)).filter((row) => row.action === 'system_auth.password_set');
    expect(set).toHaveLength(1);
  });

  it.each([
    ['初回', false, 72 * HOUR],
    ['再設定', true, HOUR],
  ])('%sの期限が切れると使えない', async (_, reset, lifetime) => {
    const admin = await invite();
    let { token } = admin;
    if (reset) {
      expect((await setPassword(token)).status).toBe(204);
      const sent = await resend(admin);
      expect(sent[0]?.subject).toBe('システム管理者のパスワードの再設定のご案内');
      token = systemTokenIn(sent[0]?.text ?? '');
    }
    const issuedAt = fixture.clock.now;

    fixture.clock.advance(lifetime);
    await expectInvalidLink(token);

    fixture.clock.now = new Date(issuedAt.getTime() + lifetime - 1);
    expect((await setPassword(token)).status).toBe(204);
    fixture.clock.now = issuedAt;
  });

  it('送り直すと、前のリンクは使えない', async () => {
    const admin = await invite();

    const sent = await resend(admin);

    await expectInvalidLink(admin.token);
    expect((await setPassword(systemTokenIn(sent[0]?.text ?? ''))).status).toBe(204);
  });

  it('無効にした人のリンクは使えず、メールも送らない', async () => {
    const admin = await invite();
    await resetSystemAdmin(cluster.env, admin.loginId);

    await disableSystemAdmin(cluster.env, admin.loginId);

    await expectInvalidLink(admin.token);
    expect(
      await runSystemJob(cluster, 'system_auth.password_link', admin.id, fixture.clock.now),
    ).toEqual([]);
  });

  it('ログイン ID と同じパスワードは使えない', async () => {
    const { loginId, token } = await invite();

    const response = await setPassword(token, loginId.toUpperCase());

    expect(await errorCode(response)).toBe('password_not_allowed');
  });
});

describe('ログインの失敗', () => {
  it('理由によらず同じ応答で、検証は 1 回、入力した値を記録しない', async () => {
    const active = await addSystemAdmin(cluster, hasher);
    const invited = await addSystemAdmin(cluster, hasher, { invited: true });
    const disabled = await addSystemAdmin(cluster, hasher, { disabled: true });
    const unknown = newLoginId();
    const wrong = 'wrong password of someone';
    const cases = [
      { loginId: unknown, password: PASSWORD },
      { loginId: active.loginId, password: wrong },
      { loginId: invited.loginId, password: PASSWORD },
      { loginId: disabled.loginId, password: PASSWORD },
    ];
    const before = await query<{ id: string }>('SELECT id FROM control_audit_logs');

    for (const input of cases) {
      calls.verify = 0;
      const response = await systemLogin(fixture, input);
      expect([response.status, await errorCode(response), calls.verify]).toEqual([
        401,
        'invalid_credentials',
        1,
      ]);
      expect(response.headers.get('set-cookie')).toBeNull();
    }

    const rows = await query<{ action: string; target_id: string | null; detail: unknown }>(
      `SELECT action, target_id, detail FROM control_audit_logs
       WHERE NOT (id = ANY($1::uuid[])) ORDER BY id`,
      [before.map((row) => row.id)],
    );
    expect(rows).toEqual(
      [
        [null, 'invalid_credentials'],
        [active.id, 'invalid_credentials'],
        [invited.id, 'invalid_credentials'],
        [disabled.id, 'user_disabled'],
      ].map(([targetId, reason]) => ({
        action: 'system_auth.login_failed',
        target_id: targetId,
        detail: { reason },
      })),
    );
    const written = JSON.stringify(rows) + fixture.log.lines.join();
    for (const secret of [unknown, PASSWORD, wrong]) expect(written).not.toContain(secret);
  });

  it.each([
    ['いる ID', true],
    ['いない ID', false],
  ])('%s は、5 回の失敗で 429 になり、制限の開始を残す', async (_, exists) => {
    const admin = exists ? await addSystemAdmin(cluster, hasher) : undefined;
    const loginId = admin?.loginId ?? newLoginId();
    const input = { loginId, password: 'wrong password of someone' };
    const blockedLogs = () =>
      fixture.log.entries().filter((entry) => entry['event'] === 'system_login_blocked');
    const warned = blockedLogs().length;
    const count = async () =>
      (
        await query(
          `SELECT FROM control_audit_logs WHERE action = 'system_auth.login_blocked'
           AND target_id IS NOT DISTINCT FROM $1 AND detail = '{"seconds": 60}'`,
          [admin?.id ?? null],
        )
      ).length;
    const counted = await count();

    for (let i = 0; i < 5; i++) expect((await systemLogin(fixture, input)).status).toBe(401);
    const response = await systemLogin(fixture, { loginId, password: PASSWORD });

    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(await count()).toBe(counted + 1);
    expect(blockedLogs().slice(warned)).toEqual([expect.objectContaining({ level: 'warn' })]);
    expect(JSON.stringify(blockedLogs())).not.toContain(loginId);
  });
});

describe('session', () => {
  it('操作がなければ 30 分で切れる', async () => {
    const cookie = await systemSignIn(fixture, await addSystemAdmin(cluster, hasher));

    fixture.clock.advance(29 * MINUTE);
    expect(await statusOf(cookie)).toBe(200);
    fixture.clock.advance(30 * MINUTE);
    expect(await statusOf(cookie)).toBe(401);
  });

  it('操作を続けても 8 時間で切れ、期限切れの行は掃除される', async () => {
    const admin = await addSystemAdmin(cluster, hasher);
    const cookie = await systemSignIn(fixture, admin);
    const startedAt = fixture.clock.now;

    while (fixture.clock.now.getTime() + 29 * MINUTE < startedAt.getTime() + 8 * HOUR) {
      fixture.clock.advance(29 * MINUTE);
      expect(await statusOf(cookie)).toBe(200);
    }
    fixture.clock.now = new Date(startedAt.getTime() + 8 * HOUR);
    expect(await statusOf(cookie)).toBe(401);

    const [cleanup] = authControlJobs;
    const ctx = Object.freeze({
      ...createPublicContext({ now: fixture.clock.now, log: silentLog }),
      control: cluster.control,
    });
    await runControlJob(
      cleanup,
      ctx,
      {},
      {
        mailer: createTestMailer().mailer,
        events: createTestEvents().events,
        signal: new AbortController().signal,
      },
    );
    expect(
      await query('SELECT FROM system_sessions WHERE system_admin_id = $1', [admin.id]),
    ).toEqual([]);
  });

  it('前の session を消し、1 人 5 件まで残す', async () => {
    const admin = await addSystemAdmin(cluster, hasher);
    const cookies: string[] = [];
    for (let i = 0; i < 6; i++) {
      cookies.push(await systemSignIn(fixture, admin));
      fixture.clock.advance(1000);
    }

    expect(await Promise.all(cookies.map(statusOf))).toEqual([401, 200, 200, 200, 200, 200]);

    const replaced = cookies[5] ?? '';
    await systemSignIn(fixture, admin, { cookie: replaced });
    expect(await statusOf(replaced)).toBe(401);
  });

  it('無効にすると、次の request から 401', async () => {
    const admin = await addSystemAdmin(cluster, hasher);
    const cookie = await systemSignIn(fixture, admin);

    await disableSystemAdmin(cluster.env, admin.loginId);

    expect(await statusOf(cookie)).toBe(401);
    expect((await systemLogin(fixture, admin)).status).toBe(401);
  });

  it('パスワードを設定すると、次の request から 401', async () => {
    const admin = await addSystemAdmin(cluster, hasher);
    const cookie = await systemSignIn(fixture, admin);
    const sent = await resend(admin);
    // リンクを使うまでは使える
    expect(await statusOf(cookie)).toBe(200);

    expect((await setPassword(systemTokenIn(sent[0]?.text ?? ''))).status).toBe(204);

    expect(await statusOf(cookie)).toBe(401);
    expect((await systemLogin(fixture, admin)).status).toBe(401);
  });
});

describe('設定と同時の処理', () => {
  /**
   * system_sessions の書き込みを止めて run を実行する。設定も無効化も、この table の DELETE で待つ。
   * run が release を呼ぶか終わると、放す
   */
  async function holdingSessions(run: (release: () => Promise<unknown>) => Promise<void>) {
    const holder = await cluster.connect({
      user: cluster.env.names.opsUser,
      password: (await cluster.env.secrets.get(opsPasswordName)) ?? '',
      database: cluster.env.names.controlDatabase,
    });
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE system_sessions IN EXCLUSIVE MODE');
    const release = () => holder.query('COMMIT');
    try {
      await run(release);
    } finally {
      await release();
    }
  }

  /** count 件の接続が lock を待つまで待つ。pg_stat_activity は transaction の外から読む */
  const waitForWaiters = (count: number) =>
    expect
      .poll(
        async () => {
          const [result] = await query<{ count: number }>(
            `SELECT count(DISTINCT l.pid)::int AS count FROM pg_locks l
             JOIN pg_stat_activity a ON a.pid = l.pid
             WHERE NOT l.granted AND a.datname = current_database()`,
          );
          return result?.count;
        },
        { timeout: 4_000 },
      )
      .toBe(count);

  it.each([
    ['設定', 204],
    ['無効化', 409],
  ])('無効化と同時で%sが先でも、session もログインも使えない', async (first, status) => {
    const admin = await addSystemAdmin(cluster, hasher);
    const cookie = await systemSignIn(fixture, admin);
    const token = systemTokenIn((await resend(admin))[0]?.text ?? '');
    const set = () => setPassword(token);
    const disable = () => disableSystemAdmin(cluster.env, admin.loginId);

    await holdingSessions(async (release) => {
      let setting: ReturnType<typeof set>;
      let disabling: ReturnType<typeof disable>;
      if (first === '設定') {
        setting = set();
        await waitForWaiters(1);
        disabling = disable();
      } else {
        disabling = disable();
        await waitForWaiters(1);
        setting = set();
      }
      await waitForWaiters(2);
      await release();

      expect((await setting).status).toBe(status);
      await expect(disabling).resolves.toMatchObject({ changed: true });
    });

    expect(await statusOf(cookie)).toBe(401);
    for (const password of [PASSWORD, NEW_PASSWORD]) {
      expect((await systemLogin(fixture, { ...admin, password })).status).toBe(401);
    }
    for (const table of ['system_sessions', 'system_admin_tokens']) {
      expect(await query(`SELECT FROM ${table} WHERE system_admin_id = $1`, [admin.id])).toEqual(
        [],
      );
    }
  });

  it('設定の途中で始まった発行は、再設定のリンクになる', async () => {
    const admin = await invite();
    await holdingSessions(async (release) => {
      const setting = setPassword(admin.token);
      await waitForWaiters(1);
      const issuing = resend(admin);
      await waitForWaiters(2);
      await release();

      expect((await setting).status).toBe(204);
      expect((await issuing)[0]?.subject).toBe('システム管理者のパスワードの再設定のご案内');
    });

    expect(
      await query(
        'SELECT purpose, expires_at FROM system_admin_tokens WHERE system_admin_id = $1',
        [admin.id],
      ),
    ).toEqual([{ purpose: 'reset', expires_at: new Date(fixture.clock.now.getTime() + HOUR) }]);
  });

  it('最初の発行が同時に 2 つでも、後のリンクが 1 つ残る', async () => {
    const loginId = newLoginId();
    const id = await createSystemAdmin(cluster.env, { loginId, email: `${loginId}@test.example` });
    const issue = () => runSystemJob(cluster, 'system_auth.password_link', id, fixture.clock.now);

    const sent = await Promise.all([issue(), issue()]);

    const statuses: number[] = [];
    for (const mails of sent) {
      statuses.push((await setPassword(systemTokenIn(mails[0]?.text ?? ''))).status);
    }
    expect(statuses.sort()).toEqual([204, 409]);
  });
});

describe('回数の制限', () => {
  const ip = { maxAttempts: 3, windowMs: 15 * MINUTE, blockMs: 15 * MINUTE };
  const wrong = 'wrong password of someone';

  it('接続元の回数は、テナントのログインと共有する', async () => {
    const limited = createAuthFixture(cluster, { hasher, limits: { ip } });
    const user = await addUser(tenant, { hasher });
    const admin = await addSystemAdmin(cluster, hasher);
    const from = { ip: '192.0.2.20' };

    for (let i = 0; i < 2; i++) await limited.login({ ...user, password: wrong }, from);
    expect((await systemLogin(limited, admin, from)).status).toBe(204);
    // 成功した分は戻るので、もう 1 回数えられる
    expect((await systemLogin(limited, { ...admin, password: wrong }, from)).status).toBe(401);

    expect((await systemLogin(limited, admin, from)).status).toBe(429);
    expect((await limited.login(user, from)).status).toBe(429);
  });

  it('同じ文字列のログイン ID でも、テナントの利用者とは別に数える', async () => {
    const admin = await addSystemAdmin(cluster, hasher);
    const user = await addUser(tenant, { hasher, loginId: admin.loginId });
    const other = await addSystemAdmin(cluster, hasher);
    const namesake = await addUser(tenant, { hasher, loginId: other.loginId });

    for (let i = 0; i < 5; i++) {
      await fixture.login({ ...user, password: wrong });
      await systemLogin(fixture, { ...other, password: wrong });
    }

    expect((await fixture.login(user)).status).toBe(429);
    expect((await systemLogin(fixture, admin)).status).toBe(204);
    expect((await systemLogin(fixture, other)).status).toBe(429);
    expect((await fixture.login(namesake)).status).toBe(204);
  });

  it('設定は接続元の回数に数え、使えない token では hash を計算しない', async () => {
    let hashed = 0;
    const counting = {
      ...hasher,
      hash: (password: string) => {
        hashed += 1;
        return hasher.hash(password);
      },
    };
    const limited = createAuthFixture(cluster, { hasher: counting, limits: { ip } });
    const admin = await addSystemAdmin(cluster, hasher);
    const from = { ip: '192.0.2.21' };
    const attempt = () =>
      limited.send('POST', '/api/system/auth/password/set', {
        body: { token: 'A'.repeat(43), newPassword: NEW_PASSWORD },
        ...from,
      });
    // 起動時の、見せかけの hash の分を除く
    hashed = 0;

    for (let i = 0; i < 3; i++) expect((await attempt()).status).toBe(409);
    expect((await attempt()).status).toBe(429);

    expect(hashed).toBe(0);
    expect((await systemLogin(limited, admin, from)).status).toBe(429);
  });

  it('設定に成功すると、ログイン ID の制限が消える', async () => {
    const admin = await addSystemAdmin(cluster, hasher);
    const token = systemTokenIn((await resend(admin))[0]?.text ?? '');
    for (let i = 0; i < 5; i++) await systemLogin(fixture, { ...admin, password: wrong });
    expect((await systemLogin(fixture, admin)).status).toBe(429);

    expect((await setPassword(token)).status).toBe(204);

    const response = await systemLogin(fixture, { ...admin, password: NEW_PASSWORD });
    expect(response.status).toBe(204);
  });
});

describe('テナントの利用者との取り違え', () => {
  const tokenOf = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);

  /** 一覧の API を、cookie を付けて呼び、すべて 401 になることを確かめる */
  async function rejectAll(routes: (typeof apiRoutes)[number][], cookies: string[]) {
    expect(routes.length).toBeGreaterThan(0);
    for (const { method, path } of routes) {
      const url = path.replace(/:[^/]+/g, () => randomUUID());
      for (const cookie of cookies) {
        const response = await fixture.send(method.toUpperCase(), url, { cookie });
        expect([method, path, response.status]).toEqual([method, path, 401]);
      }
    }
  }

  it('テナント管理者の session では、システム管理の API を使えない', async () => {
    const user = await addUser(tenant, { hasher, roles: ['tenant_admin'] });
    const cookie = await fixture.signIn(user);

    await rejectAll(
      apiRoutes.filter((route) => route.access === 'system_admin'),
      [cookie, `__Host-system-session=${tokenOf(cookie)}`],
    );
    expect((await fixture.send('GET', '/api/me', { cookie })).status).toBe(200);
  });

  it('システム管理者の session では、テナントの API を使えない', async () => {
    const cookie = await systemSignIn(fixture, await addSystemAdmin(cluster, hasher));

    await rejectAll(
      apiRoutes.filter((route) => route.access !== 'public' && route.access !== 'system_admin'),
      [cookie, `__Host-session=${tokenOf(cookie)}`],
    );
    expect(await statusOf(cookie)).toBe(200);
  });
});

describe('アプリの DB user', () => {
  it.each([
    `INSERT INTO system_admins (login_id, email) VALUES ('intruder', 'intruder@test.example')`,
    `UPDATE system_admins SET email = 'intruder@test.example'`,
    'DELETE FROM system_admins',
  ])('system_admins を変えられない: %s', async (statement) => {
    const client = await cluster.connect({
      user: cluster.env.names.controlAppUser,
      password: (await cluster.env.secrets.get(controlPasswordName)) ?? '',
      database: cluster.env.names.controlDatabase,
    });

    expect(await codeOf(client.query(statement))).toBe('42501');
  });
});
