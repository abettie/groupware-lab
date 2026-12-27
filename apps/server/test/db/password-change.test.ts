// ログイン中のパスワードの変更を、本物の DB で確かめる
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authTenantJobs } from '../../src/platform/auth/index.ts';
import { addUser, newAddress, PASSWORD } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { jobRows, waitFor } from '../support/jobs.ts';
import {
  auditRows,
  changeRequest,
  errorCode,
  gatedHasher,
  issueToken,
  NEW_PASSWORD,
  passwordFixture,
  setRequest,
} from '../support/password.ts';

let cluster: TestCluster;
let a: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1, { tenant: authTenantJobs });
  cluster = created;
  [a] = created.tenants as [TestTenant];
});

afterAll(() => cluster.close());

const signedIn = async (options: Parameters<typeof passwordFixture>[1] = {}) => {
  const fixture = passwordFixture(cluster, options);
  const user = await addUser(a);
  const cookie = await fixture.signIn(user);
  return { fixture, user, cookie };
};

const wrong = 'wrong password value';

describe('POST /api/me/password', () => {
  it('変更した端末だけが、新しい cookie で使える', async () => {
    const { fixture, user, cookie } = await signedIn();
    const other = await fixture.signIn(user);
    const token = await issueToken(cluster, a, user, fixture.clock.now);
    const me = async (value: string) =>
      (await fixture.send('GET', '/api/me', { cookie: value })).status;

    const res = await changeRequest(fixture, cookie, PASSWORD);

    expect(res.status).toBe(204);
    const renewed = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect(renewed).toMatch(/^__Host-session=.{43}$/);
    expect(await me(renewed)).toBe(200);
    expect(await me(cookie)).toBe(401);
    expect(await me(other)).toBe(401);
    expect((await fixture.login(user)).status).toBe(401);
    expect((await fixture.login({ ...user, password: NEW_PASSWORD })).status).toBe(204);
    // 発行済みのリンクも使えない
    expect((await setRequest(fixture, a.code, token)).status).toBe(409);
    const rows = await auditRows(a.ops, user.id);
    expect(rows).toContainEqual({
      action: 'auth.password_changed',
      actor_type: 'user',
      detail: {},
    });
    const jobs = await jobRows(a.ops, 'auth.password_changed');
    const written = JSON.stringify([rows, jobs]) + fixture.log.lines.join();
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain(NEW_PASSWORD);
    expect(written).not.toContain(renewed.split('=')[1]);
  });

  it('推測されやすい値は拒否し、回数に数えない', async () => {
    const { fixture, user, cookie } = await signedIn();

    for (let i = 0; i < 6; i++) {
      const res = await changeRequest(fixture, cookie, wrong, user.loginId);
      expect(await errorCode(res)).toBe('password_not_allowed');
    }

    expect((await fixture.login(user)).status).toBe(204);
  });

  it('現在のパスワードの失敗は、ログインの失敗と同じ回数に数える', async () => {
    const { fixture, user, cookie } = await signedIn();
    for (let i = 0; i < 3; i++) await fixture.login({ ...user, password: wrong });
    for (let i = 0; i < 2; i++) {
      const res = await changeRequest(fixture, cookie, wrong);
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe('current_password_incorrect');
    }

    expect((await fixture.login(user)).status).toBe(429);
    expect((await changeRequest(fixture, cookie, PASSWORD)).status).toBe(429);
    const actions = (await auditRows(a.ops, user.id)).map((row) => row.action);
    expect(actions.filter((action) => action === 'auth.password_change_failed')).toHaveLength(2);
    expect(actions).toContain('auth.login_blocked');
  });

  it('変更の失敗だけでも、ログインが制限される', async () => {
    const { fixture, user, cookie } = await signedIn();
    const ip = newAddress();
    for (let i = 0; i < 5; i++) await changeRequest(fixture, cookie, wrong, NEW_PASSWORD, ip);

    expect((await fixture.login(user)).status).toBe(429);
  });

  it('同時の 2 件は、1 件だけ成功する', async () => {
    const gate = gatedHasher();
    const { fixture, user, cookie } = await signedIn({ hasher: gate.hasher });
    const second = await fixture.signIn(user);
    gate.hold();

    const requests = [
      changeRequest(fixture, cookie, PASSWORD, `${NEW_PASSWORD} one`),
      changeRequest(fixture, second, PASSWORD, `${NEW_PASSWORD} two`),
    ];
    // 2 件とも現在のパスワードの確認を終えてから、書き込みに進ませる
    await waitFor('2 件の hash の計算', () => gate.calls.waiting === 2);
    gate.open();
    const responses = await Promise.all(requests);

    expect(responses.map((res) => res.status).sort()).toEqual([204, 401]);
    const actions = (await auditRows(a.ops, user.id)).map((row) => row.action);
    expect(actions.filter((action) => action === 'auth.password_changed')).toHaveLength(1);
  });

  it('hash の枠が満杯なら 503 で、回数を数えない', async () => {
    const gate = gatedHasher();
    const { fixture, user, cookie } = await signedIn({
      hasher: gate.hasher,
      limits: { hash: { concurrency: 1, maxWaiting: 0 } },
    });
    gate.hold();
    const running = changeRequest(fixture, cookie, PASSWORD);
    await waitFor('hash の計算', () => gate.calls.waiting === 1);

    const busy = await fixture.login(user);
    gate.open();

    expect(busy.status).toBe(503);
    expect((await running).status).toBe(204);
  });
});
