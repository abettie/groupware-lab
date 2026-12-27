// ログイン、session、ログアウトを、本物の DB と createApp + createAuth で確かめる
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { permissionsOf } from '@groupware-lab/contract/common/permission';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiRoutes } from '../../src/entry/routes.ts';
import { addUser, createAuthFixture, MINUTE, ORIGIN, PASSWORD } from '../support/auth.ts';
import type { AuthFixture, TestUser } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let controlOps: pg.Client;
let fixture: AuthFixture;

const HOUR = 60 * MINUTE;

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  controlOps = await cluster.ops(cluster.env.names.controlDatabase);
  fixture = createAuthFixture(cluster);
});

afterAll(() => cluster.close());

const tokenOf = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);
const hashOf = (cookie: string) => createHash('sha256').update(tokenOf(cookie)).digest();

const sessionOf = async (cookie: string) =>
  (
    await controlOps.query<{ tenant_id: string; user_id: string; last_seen_at: Date }>(
      'SELECT * FROM sessions WHERE token_hash = $1',
      [hashOf(cookie)],
    )
  ).rows[0];

const me = (cookie?: string, headers?: Record<string, string>) =>
  fixture.send('GET', '/api/me', { cookie, ...(headers && { headers }) });

const statusOf = async (cookie?: string) => (await me(cookie)).status;

const logout = (cookie: string) => fixture.send('POST', '/api/auth/logout', { cookie });

const auditOf = async (tenant: TestTenant, userId: string) =>
  (
    await tenant.ops.query<Record<string, unknown>>(
      'SELECT * FROM audit_logs WHERE target_id = $1 ORDER BY id',
      [userId],
    )
  ).rows;

const signedIn = async (tenant = a) => {
  const user = await addUser(tenant);
  return { user, cookie: await fixture.signIn(user) };
};

describe('ログイン、/api/me、ログアウト', () => {
  it('一連の操作ができ、監査ログに秘密の値がない', async () => {
    const user = await addUser(a);

    const res = await fixture.login(user, { ip: '192.0.2.10' });

    expect(res.status).toBe(204);
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toMatch(
      /^__Host-session=[A-Za-z0-9_-]{43}; Max-Age=604800; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    const cookie = setCookie.split(';')[0] ?? '';
    const meResponse = await me(cookie);
    expect(meResponse.status).toBe(200);
    expect(await meResponse.json()).toEqual({
      user: { id: user.id, loginId: user.loginId, displayName: `name ${user.loginId}` },
      tenant: { code: a.code, name: `Test ${a.code}` },
      // ロールのない人は、一般ユーザーの権限
      permissions: [...permissionsOf([])],
    });

    const loggedOut = await logout(cookie);

    expect(loggedOut.status).toBe(204);
    expect(loggedOut.headers.get('set-cookie')).toBe(
      '__Host-session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax',
    );
    expect(await sessionOf(cookie)).toBeUndefined();
    expect(await statusOf(cookie)).toBe(401);

    const rows = await auditOf(a, user.id);
    expect(rows).toMatchObject([
      {
        action: 'auth.login_succeeded',
        actor_type: 'anonymous',
        actor_id: null,
        target_type: 'user',
        detail: {},
        ip_address: '192.0.2.10',
        occurred_at: fixture.clock.now,
      },
      { action: 'auth.logged_out', actor_type: 'user', actor_id: user.id, detail: {} },
    ]);
    const written = JSON.stringify(rows) + fixture.log.lines.join();
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain(tokenOf(cookie));
  });

  it('テナントコードとログイン ID は、大文字でも入力できる', async () => {
    const user = await addUser(a);

    const res = await fixture.login({
      tenantCode: ` ${a.code.toUpperCase()} `,
      loginId: user.loginId.toUpperCase(),
      password: PASSWORD,
    });

    expect(res.status).toBe(204);
  });
});

describe('session の固定', () => {
  it('送られた値を使わず、前の session を消して作り直す', async () => {
    const { user, cookie: first } = await signedIn();
    const forged = `__Host-session=${randomBytes(32).toString('base64url')}`;

    const second = await fixture.signIn(user, { cookie: first });
    const third = await fixture.signIn(user, { cookie: forged });

    expect(new Set([first, second, third, forged]).size).toBe(4);
    expect(await statusOf(first)).toBe(401);
    expect(await statusOf(forged)).toBe(401);
    // 別の端末の session は残る
    expect(await statusOf(second)).toBe(200);
    expect(await statusOf(third)).toBe(200);
  });

  it('DB に生の token がない', async () => {
    const { cookie } = await signedIn();

    const rows = await controlOps.query<{ text: string }>('SELECT s::text AS text FROM sessions s');

    expect(await sessionOf(cookie)).toBeDefined();
    const text = rows.rows.map((row) => row.text).join();
    expect(text).not.toContain(tokenOf(cookie));
    expect(text).not.toContain(Buffer.from(tokenOf(cookie)).toString('hex'));
  });
});

describe('CSRF', () => {
  const origins: [string, Record<string, string>][] = [
    ['違う', { origin: 'http://evil.example' }],
    ['null', { origin: 'null' }],
    ['後ろが違う', { origin: `${ORIGIN}.evil.example` }],
    ['大文字', { origin: ORIGIN.toUpperCase() }],
    ['なし', { origin: '' }],
  ];

  it.each(origins)('Origin が%sと、ログインもログアウトもできない', async (_, headers) => {
    const { user, cookie } = await signedIn();
    const other = await addUser(a);

    const login = await fixture.login(other, { headers });
    const out = await fixture.send('POST', '/api/auth/logout', { cookie, headers });

    expect([login.status, out.status]).toEqual([403, 403]);
    expect(login.headers.get('set-cookie')).toBeNull();
    expect(out.headers.get('set-cookie')).toBeNull();
    expect(await statusOf(cookie)).toBe(200);
    expect(await auditOf(a, other.id)).toEqual([]);
    expect(await auditOf(a, user.id)).toHaveLength(1);
  });

  it('Origin の header がなければ拒否する', async () => {
    for (const path of ['/api/auth/login', '/api/auth/logout']) {
      expect((await fixture.app.request(path, { method: 'POST' })).status).toBe(403);
    }
  });

  it('form で送れる text/plain は受け付けない', async () => {
    const user = await addUser(a);
    const body = { tenantCode: a.code, loginId: user.loginId, password: PASSWORD };
    const send = (origin: string) =>
      fixture.send('POST', '/api/auth/login', {
        body,
        headers: { 'content-type': 'text/plain', origin },
      });

    expect((await send(ORIGIN)).status).toBe(400);
    expect((await send('http://evil.example')).status).toBe(403);
    expect(await auditOf(a, user.id)).toEqual([]);
  });
});

describe('別のテナント', () => {
  it('session の行の tenant_id で決まり、header や body では変えられない', async () => {
    const loginId = `same-${randomUUID()}`;
    const userA = await addUser(a, { loginId });
    const userB = await addUser(b, { loginId, password: 'another passphrase of B' });

    // A のコードと B のパスワードでは、どちらにも入れない
    expect((await fixture.login({ ...userA, password: userB.password })).status).toBe(401);
    const cookie = await fixture.signIn(userA);
    const res = await me(cookie, { 'x-tenant': b.code, 'x-tenant-id': b.id });

    expect(await res.json()).toMatchObject({ user: { id: userA.id }, tenant: { code: a.code } });
    expect(await sessionOf(cookie)).toMatchObject({ tenant_id: a.id, user_id: userA.id });
    const extra = await fixture.send('POST', '/api/auth/login', {
      body: { tenantCode: a.code, loginId, password: PASSWORD, tenantId: b.id },
    });
    expect(extra.status).toBe(400);

    await controlOps.query('UPDATE sessions SET tenant_id = $1 WHERE token_hash = $2', [
      b.id,
      hashOf(cookie),
    ]);
    expect(await statusOf(cookie)).toBe(401);
  });

  it('同じパスワードでも、指定したテナントのユーザーになる', async () => {
    const loginId = `both-${randomUUID()}`;
    await addUser(a, { loginId });
    const userB = await addUser(b, { loginId });

    const res = await me(await fixture.signIn(userB));

    expect(await res.json()).toMatchObject({ user: { id: userB.id }, tenant: { code: b.code } });
  });
});

describe('既存の session が使えなくなる', () => {
  const cases: [string, (user: TestUser) => Promise<unknown>][] = [
    ['無効化', (u) => a.ops.query('UPDATE users SET disabled_at = now() WHERE id = $1', [u.id])],
    [
      'session_stamp の変更',
      (u) =>
        a.ops.query('UPDATE user_credentials SET session_stamp = $1 WHERE user_id = $2', [
          randomUUID(),
          u.id,
        ]),
    ],
  ];

  it.each(cases)('%sの次の request は 401', async (_, change) => {
    const { user, cookie } = await signedIn();
    expect(await statusOf(cookie)).toBe(200);

    await change(user);

    expect(await statusOf(cookie)).toBe(401);
  });

  it('テナントの停止の次の request は 401', async () => {
    const { cookie } = await signedIn(b);
    const setStatus = (status: string) =>
      controlOps.query('UPDATE tenants SET status = $1 WHERE id = $2', [status, b.id]);

    await setStatus('suspended');
    try {
      expect(await statusOf(cookie)).toBe(401);
      expect((await logout(cookie)).status).toBe(401);
    } finally {
      await setStatus('active');
    }
  });

  it('操作がなければ 24 時間で切れる。last_seen_at の更新は 5 分に 1 回まで', async () => {
    const { cookie } = await signedIn();
    const start = fixture.clock.now;
    const lastSeen = async () => (await sessionOf(cookie))?.last_seen_at;

    fixture.clock.advance(5 * MINUTE - 1);
    expect(await statusOf(cookie)).toBe(200);
    expect(await lastSeen()).toEqual(start);
    fixture.clock.advance(1);
    expect(await statusOf(cookie)).toBe(200);
    expect(await lastSeen()).toEqual(fixture.clock.now);

    fixture.clock.advance(24 * HOUR - 1);
    expect(await statusOf(cookie)).toBe(200);
    fixture.clock.advance(24 * HOUR);
    expect(await statusOf(cookie)).toBe(401);
  });

  it('使い続けても 7 日で切れ、期限切れの行はログインのときに消える', async () => {
    const { user, cookie } = await signedIn();
    for (let hours = 0; hours < 7 * 24 - 23; hours += 23) {
      fixture.clock.advance(23 * HOUR);
      expect(await statusOf(cookie)).toBe(200);
    }
    // 残りは 7 時間
    fixture.clock.advance(7 * HOUR - 1);
    expect(await statusOf(cookie)).toBe(200);
    fixture.clock.advance(1);
    expect(await statusOf(cookie)).toBe(401);

    await fixture.signIn(user);

    expect(await sessionOf(cookie)).toBeUndefined();
  });
});

describe('改ざん', () => {
  it('形式や値の違う cookie は 401', async () => {
    const { cookie } = await signedIn();
    const token = tokenOf(cookie);
    const values = [
      `__Host-session=${token.startsWith('A') ? 'B' : 'A'}${token.slice(1)}`,
      `__Host-session=${token.slice(0, -1)}`,
      `__Host-session=${token}A`,
      '__Host-session=',
      `__Host-session=${'a'.repeat(5000)}`,
      // DB の値を知っても使えない
      `__Host-session=${hashOf(cookie).toString('base64url')}`,
      `__Host-session=${hashOf(cookie).toString('hex')}`,
      `session=${token}`,
      `__Secure-session=${token}`,
    ];

    for (const value of values) expect(await statusOf(value)).toBe(401);
    expect(await statusOf(cookie)).toBe(200);
  });
});

describe('認証が必要な API', () => {
  const routes = apiRoutes.filter((route) => route.access !== 'public');

  it.each(routes.map((route) => [route.method.toUpperCase(), route.path] as const))(
    '%s %s は cookie がなければ 401',
    async (method, path) => {
      const res = await fixture.send(method, path.replace(/:[^/]+/g, randomUUID()));

      expect(res.status).toBe(401);
    },
  );
});
