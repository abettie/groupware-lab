// リンクによるパスワードの設定を、本物の DB で確かめる
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authTenantJobs } from '../../src/platform/auth/index.ts';
import { throttleKeys } from '../../src/platform/auth/throttle.ts';
import { opsPasswordName } from '../../src/platform/secrets/index.ts';
import { addUser, MINUTE, newAddress, PASSWORD } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { snapshot } from '../support/isolation.ts';
import { jobRows, waitFor } from '../support/jobs.ts';
import {
  auditRows,
  errorCode,
  gatedHasher,
  issueToken,
  NEW_PASSWORD,
  passwordFixture,
  setRequest,
} from '../support/password.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let suspended: TestTenant;
let controlOps: pg.Client;

const HOUR = 60 * MINUTE;

beforeAll(async () => {
  const created = await createTestTenants(3, { tenant: authTenantJobs });
  cluster = created;
  [a, b, suspended] = created.tenants as [TestTenant, TestTenant, TestTenant];
  controlOps = await cluster.ops(cluster.env.names.controlDatabase);
});

afterAll(() => cluster.close());

const tokenCount = async (userId: string) =>
  (
    await a.ops.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM user_tokens WHERE user_id = $1',
      [userId],
    )
  ).rows[0]?.count;

const prepare = async (tenant: TestTenant = a, options: Parameters<typeof addUser>[1] = {}) => {
  const fixture = passwordFixture(cluster);
  const user = await addUser(tenant, options);
  const token = await issueToken(cluster, tenant, user, fixture.clock.now);
  return { fixture, user, token };
};

/** 拒否して、テナントの DB が変わらない */
async function expectRejected(tenant: TestTenant, run: () => Promise<Response>) {
  const before = await snapshot(tenant.ops);
  const res = await run();
  expect(res.status).toBe(409);
  expect(await errorCode(res)).toBe('password_link_invalid');
  expect(await snapshot(tenant.ops)).toBe(before);
}

describe('POST /api/auth/password/set', () => {
  it('設定でき、古い session と古いパスワードは使えなくなり、秘密の値を残さない', async () => {
    const fixture = passwordFixture(cluster);
    const user = await addUser(a);
    const cookie = await fixture.signIn(user);
    const token = await issueToken(cluster, a, user, fixture.clock.now);

    const res = await setRequest(fixture, a.code, token);

    expect(res.status).toBe(204);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect((await fixture.send('GET', '/api/me', { cookie })).status).toBe(401);
    const sessions = await controlOps.query('SELECT 1 FROM sessions WHERE user_id = $1', [user.id]);
    expect(sessions.rowCount).toBe(0);
    expect((await fixture.login(user)).status).toBe(401);
    expect((await fixture.login({ ...user, password: NEW_PASSWORD })).status).toBe(204);
    expect(await tokenCount(user.id)).toBe(0);

    const rows = await auditRows(a.ops, user.id);
    expect(rows).toContainEqual({
      action: 'auth.password_set',
      actor_type: 'anonymous',
      detail: { purpose: 'reset' },
    });
    const jobs = await jobRows(a.ops, 'auth.password_changed');
    expect(jobs.at(-1)?.data?.data).toEqual({
      userId: user.id,
      changedAt: fixture.clock.now.toISOString(),
    });
    const written = JSON.stringify([rows, jobs]) + fixture.log.lines.join();
    expect(written).not.toContain(token);
    expect(written).not.toContain(NEW_PASSWORD);
    expect(written).not.toContain('/password/set#');
  });

  it('後始末(共通 DB)が失敗しても成功にし、古い session は使えない', async () => {
    let armed = false;
    let broken = false;
    let secret = '';
    // hash の計算の後の transaction は後始末だけなので、そこから失敗させる
    const loginControl = new Proxy(cluster.control, {
      get(target, property) {
        if (broken && property === 'transaction') {
          return () => Promise.reject(new Error(secret));
        }
        return Reflect.get(target, property) as unknown;
      },
    });
    const gate = gatedHasher();
    const fixture = passwordFixture(cluster, {
      loginControl,
      hasher: {
        ...gate.hasher,
        hash: (password) => {
          broken = armed;
          return gate.hasher.hash(password);
        },
      },
    });
    const user = await addUser(a);
    const cookie = await fixture.signIn(user);
    const token = await issueToken(cluster, a, user, fixture.clock.now);
    armed = true;
    secret = `${token} ${NEW_PASSWORD}`;

    const res = await setRequest(fixture, a.code, token);

    expect(res.status).toBe(204);
    expect((await fixture.send('GET', '/api/me', { cookie })).status).toBe(401);
    const warned = fixture.log
      .entries()
      .filter((entry) => entry['event'] === 'password_set_cleanup_failed');
    expect(warned).toMatchObject([{ level: 'warn' }]);
    expect(fixture.log.lines.join()).not.toContain(token);
    expect(fixture.log.lines.join()).not.toContain(NEW_PASSWORD);
    broken = false;
    armed = false;
    expect((await fixture.login({ ...user, password: NEW_PASSWORD })).status).toBe(204);
  });

  it('招待中の人は、initial のリンクで設定できる', async () => {
    const { fixture, user, token } = await prepare(a, { invited: true });
    fixture.clock.advance(72 * HOUR - 1);

    expect((await setRequest(fixture, a.code, token)).status).toBe(204);
    expect((await fixture.login({ ...user, password: NEW_PASSWORD })).status).toBe(204);
  });

  it.each([
    ['reset', false, HOUR],
    ['initial', true, 72 * HOUR],
  ])('%s のリンクは、期限の時刻から使えない', async (_, invited, lifetime) => {
    const { fixture, token } = await prepare(a, { invited });
    fixture.clock.advance(lifetime);

    await expectRejected(a, () => setRequest(fixture, a.code, token));
  });

  it('使ったリンクと、存在しない token は使えない', async () => {
    const { fixture, token } = await prepare();
    expect((await setRequest(fixture, a.code, token)).status).toBe(204);

    await expectRejected(a, () => setRequest(fixture, a.code, token));
    const forged = randomBytes(32).toString('base64url');
    await expectRejected(a, () => setRequest(fixture, a.code, forged));
  });

  it('再発行すると、古いリンクは使えない', async () => {
    const { fixture, user, token } = await prepare();
    const newer = await issueToken(cluster, a, user, fixture.clock.now);

    await expectRejected(a, () => setRequest(fixture, a.code, token));
    expect(await tokenCount(user.id)).toBe(1);
    expect((await setRequest(fixture, a.code, newer)).status).toBe(204);
  });

  it('テナントコードを書き換えても、使えない', async () => {
    const { fixture, token } = await prepare();

    await expectRejected(a, () => setRequest(fixture, b.code, token));
    await expectRejected(b, () => setRequest(fixture, b.code, token));
    await expectRejected(a, () => setRequest(fixture, 'no-such-tenant', token));
  });

  it('無効なユーザーは使えない', async () => {
    const { fixture, user, token } = await prepare();
    await a.ops.query('UPDATE users SET disabled_at = now() WHERE id = $1', [user.id]);

    await expectRejected(a, () => setRequest(fixture, a.code, token));
  });

  it('停止中のテナントは使えない', async () => {
    const { fixture, token } = await prepare(suspended);
    await controlOps.query(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [suspended.id]);

    await expectRejected(suspended, () => setRequest(fixture, suspended.code, token));
  });

  it('ログイン ID とテナントコードと同じ値、よく使われる値は拒否し、token は残る', async () => {
    const loginId = 'long.login.id.0001';
    const { fixture, user, token } = await prepare(a, { loginId });

    for (const password of [loginId.toUpperCase(), '123456789012345']) {
      const res = await setRequest(fixture, a.code, token, password);
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe('password_not_allowed');
    }
    expect(await tokenCount(user.id)).toBe(1);
    expect((await setRequest(fixture, a.code, token)).status).toBe(204);
  });

  it('忘れて失敗を重ねた人が、設定の直後にログインできる', async () => {
    const { fixture, user, token } = await prepare();
    const ip = newAddress();
    for (let i = 0; i < 5; i++) await fixture.login({ ...user, password: 'wrong' }, { ip });
    expect((await fixture.login(user)).status).toBe(429);
    const keys = throttleKeys(user, ip);
    const ipCount = async () =>
      (
        await controlOps.query<{ attempt_count: number }>(
          'SELECT attempt_count FROM auth_throttles WHERE key_hash = $1',
          [keys.ip],
        )
      ).rows[0]?.attempt_count;

    expect((await setRequest(fixture, a.code, token, NEW_PASSWORD, ip)).status).toBe(204);

    // 成功した分だけ戻る
    expect(await ipCount()).toBe(5);
    expect((await fixture.login({ ...user, password: NEW_PASSWORD })).status).toBe(204);
  });

  it('接続元の回数の制限は、ログインと共有する', async () => {
    const fixture = passwordFixture(cluster, {
      limits: { ip: { maxAttempts: 2, windowMs: HOUR, blockMs: HOUR } },
    });
    const ip = newAddress();
    const forged = () => randomBytes(32).toString('base64url');
    await setRequest(fixture, a.code, forged(), NEW_PASSWORD, ip);
    await setRequest(fixture, a.code, forged(), NEW_PASSWORD, ip);

    expect((await setRequest(fixture, a.code, forged(), NEW_PASSWORD, ip)).status).toBe(429);
    const user = await addUser(a);
    expect((await fixture.login(user, { ip })).status).toBe(429);
  });

  it('でたらめな token では hash を計算せず、枠が満杯なら 503 で token は残る', async () => {
    const gate = gatedHasher();
    const fixture = passwordFixture(cluster, {
      hasher: gate.hasher,
      limits: { hash: { concurrency: 1, maxWaiting: 0 } },
    });
    const first = await addUser(a);
    const second = await addUser(a);
    const firstToken = await issueToken(cluster, a, first, fixture.clock.now);
    const secondToken = await issueToken(cluster, a, second, fixture.clock.now);
    // 起動のときの見せかけの hash の分は除く
    const atStart = gate.calls.hash;
    await setRequest(fixture, a.code, randomBytes(32).toString('base64url'));
    expect(gate.calls.hash).toBe(atStart);

    gate.hold();
    const running = setRequest(fixture, a.code, firstToken);
    await waitFor('hash の計算', () => gate.calls.waiting === 1);
    const busy = await setRequest(fixture, a.code, secondToken);
    gate.open();

    expect(busy.status).toBe(503);
    expect(busy.headers.get('retry-after')).toBe('5');
    expect((await running).status).toBe(204);
    expect(await tokenCount(second.id)).toBe(1);
  });

  it('同じ token の同時の 2 件は、1 件だけ成功する', async () => {
    const gate = gatedHasher();
    const fixture = passwordFixture(cluster, { hasher: gate.hasher });
    const user = await addUser(a);
    const token = await issueToken(cluster, a, user, fixture.clock.now);
    gate.hold();

    const requests = [
      setRequest(fixture, a.code, token, `${NEW_PASSWORD} one`),
      setRequest(fixture, a.code, token, `${NEW_PASSWORD} two`),
    ];
    // 2 件とも token の確認を終えてから、書き込みに進ませる
    await waitFor('2 件の hash の計算', () => gate.calls.waiting === 2);
    gate.open();
    const responses = await Promise.all(requests);

    expect(responses.map((res) => res.status).sort()).toEqual([204, 409]);
    const set = (await auditRows(a.ops, user.id)).filter((r) => r.action === 'auth.password_set');
    expect(set).toHaveLength(1);
  });

  it('無効化と重なった場合は、設定しない', async () => {
    const { fixture, user, token } = await prepare();
    const holder: pg.Client = await cluster.connect({
      user: cluster.env.names.opsUser,
      password: (await cluster.env.secrets.get(opsPasswordName)) ?? '',
      database: a.database,
    });
    await holder.query('BEGIN');
    await holder.query('UPDATE users SET disabled_at = now() WHERE id = $1', [user.id]);

    const request = setRequest(fixture, a.code, token);
    // 設定の側が、user の行の lock を待つ
    await waitFor('lock の待ち', async () => {
      const { rowCount } = await holder.query(
        `SELECT 1 FROM pg_locks WHERE NOT granted AND pid <> pg_backend_pid()`,
      );
      return rowCount === 1;
    });
    await holder.query('COMMIT');
    const res = await request;

    expect(res.status).toBe(409);
    expect(await tokenCount(user.id)).toBe(1);
    expect((await auditRows(a.ops, user.id)).map((r) => r.action)).not.toContain(
      'auth.password_set',
    );
    await a.ops.query('UPDATE users SET disabled_at = NULL WHERE id = $1', [user.id]);
    expect((await fixture.login({ ...user, password: PASSWORD })).status).toBe(204);
  });
});
