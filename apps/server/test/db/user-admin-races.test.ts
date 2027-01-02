// ユーザーの管理と、本人の認証の操作や worker の job を重ねて、本物の DB で確かめる
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantJobs } from '../../src/entry/jobs.ts';
import type { PasswordHasher } from '../../src/platform/auth/password-hasher.ts';
import { opsPasswordName } from '../../src/platform/secrets/index.ts';
import { addUser, fakeHasher, type AuthFixture } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { waitFor } from '../support/jobs.ts';
import {
  changeRequest,
  errorCode,
  gatedHasher,
  issueToken,
  NEW_PASSWORD,
  passwordFixture,
  setRequest,
  tokenIn,
} from '../support/password.ts';
import { runLinkJob, signedIn, userApi, userOf } from '../support/user-admin.ts';

let cluster: TestCluster;
let tenant: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1, { tenant: tenantJobs });
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
});

afterAll(() => cluster.close());

async function setup(hasher: PasswordHasher = fakeHasher().hasher) {
  const fixture = passwordFixture(cluster, { hasher, control: cluster.openControl(4) });
  const admin = await signedIn(fixture, tenant, hasher, { roles: ['tenant_admin'] });
  return { fixture, api: userApi(fixture, () => admin), hasher };
}

const rows = async (statement: string, userId: string) =>
  (await tenant.ops.query<Record<string, unknown>>(statement, [userId])).rows;
const credentialsOf = (userId: string) =>
  rows('SELECT 1 FROM user_credentials WHERE user_id = $1', userId);
const tokensOf = (userId: string) => rows('SELECT 1 FROM user_tokens WHERE user_id = $1', userId);
const userRow = async (userId: string) =>
  (await rows('SELECT email, version, disabled_at FROM users WHERE id = $1', userId))[0];

/** 無効化して、すぐに再び有効にする */
async function disableAndEnable(api: ReturnType<typeof userApi>, userId: string) {
  const disabled = await userOf(await api.disable(userId, 1));
  await userOf(await api.enable(userId, disabled.version));
}

/**
 * 別の接続で対象の行を lock し、first、second の順に待たせてから放す。
 * 行の lock は、待った順に取れる
 */
async function overlap<A, B>(
  userId: string,
  first: () => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  const holder = await cluster.connect({
    user: cluster.env.names.opsUser,
    password: (await cluster.env.secrets.get(opsPasswordName)) ?? '',
    database: tenant.database,
  });
  // transaction の中では pg_stat_activity の内容が固定されるので、holder ではない接続で数える
  const blocked = async () => {
    const result = await tenant.ops.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_stat_activity
       WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`,
    );
    return result.rows[0]?.count;
  };
  await holder.query('BEGIN');
  await holder.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  const one = first();
  await waitFor('1 件目の lock の待ち', async () => (await blocked()) === 1);
  const two = second();
  await waitFor('2 件目の lock の待ち', async () => (await blocked()) === 2);
  await holder.query('COMMIT');
  return Promise.all([one, two]);
}

/** open するまで、パスワードの検証を止める。arm の前の検証は止めない */
function verifyGate() {
  let open: () => void = () => undefined;
  let gate: Promise<void> | undefined;
  const state = { waiting: false };
  const { hasher } = fakeHasher(async () => {
    if (!gate) return;
    state.waiting = true;
    await gate;
  });
  return {
    hasher,
    arm() {
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
    },
    reached: () => waitFor('パスワードの検証', () => state.waiting),
    open: () => {
      gate = undefined;
      open();
    },
  };
}

const meStatus = async (fixture: AuthFixture, cookie: string) =>
  (await fixture.send('GET', '/api/me', { cookie })).status;

describe('招待中の人の宛先の訂正と、リンクでの設定', () => {
  async function invited() {
    const context = await setup();
    const user = await addUser(tenant, { invited: true });
    const token = await issueToken(cluster, tenant, user, context.fixture.clock.now);
    const before = await userRow(user.id);
    const correct = () =>
      context.api.update(user.id, { version: 1, email: `new-${user.loginId}@test.example` });
    const set = () => setRequest(context.fixture, tenant.code, token);
    return { user, before, correct, set };
  }

  it('訂正が先なら、設定は password_link_invalid で、パスワードがない', async () => {
    const { user, correct, set } = await invited();

    const [corrected, rejected] = await overlap(user.id, correct, set);

    expect(corrected.status).toBe(200);
    expect(await errorCode(rejected)).toBe('password_link_invalid');
    expect(await credentialsOf(user.id)).toEqual([]);
  });

  it('設定が先なら、訂正は 409 version_conflict で、宛先が変わらない', async () => {
    const { user, before, correct, set } = await invited();

    const [done, rejected] = await overlap(user.id, set, correct);

    expect(done.status).toBe(204);
    expect([rejected.status, await errorCode(rejected)]).toEqual([409, 'version_conflict']);
    expect(await userRow(user.id)).toMatchObject({ email: before?.email, version: 2 });
    expect(await credentialsOf(user.id)).toHaveLength(1);
  });
});

describe('本人の操作の途中の無効化', () => {
  it('ログインの検証中に無効化と再有効化をすると、得られた session は使えない', async () => {
    const gate = verifyGate();
    const { fixture, api, hasher } = await setup(gate.hasher);
    const user = await addUser(tenant, { hasher });
    gate.arm();

    const login = fixture.login(user);
    await gate.reached();
    await disableAndEnable(api, user.id);
    gate.open();
    const cookie = (await login).headers.get('set-cookie')?.split(';')[0];

    // session がない応答でも、使える session がないことは同じ
    if (cookie !== undefined) expect(await meStatus(fixture, cookie)).toBe(401);
  });

  it('パスワードの変更の検証中に無効化と再有効化をすると、変更は失敗する', async () => {
    const gate = verifyGate();
    const { fixture, api, hasher } = await setup(gate.hasher);
    const user = await addUser(tenant, { hasher });
    const cookie = await fixture.signIn(user);
    gate.arm();

    const change = changeRequest(fixture, cookie, user.password);
    await gate.reached();
    await disableAndEnable(api, user.id);
    gate.open();

    expect((await change).status).toBe(401);
    expect((await fixture.login({ ...user, password: NEW_PASSWORD })).status).toBe(401);
    expect((await fixture.login(user)).status).toBe(204);
  });

  it('リンクでの設定の hash の計算中に無効化すると、パスワードも session もできない', async () => {
    const gate = gatedHasher();
    const { fixture, api } = await setup(gate.hasher);
    const user = await addUser(tenant, { invited: true });
    const token = await issueToken(cluster, tenant, user, fixture.clock.now);
    gate.hold();

    const set = setRequest(fixture, tenant.code, token);
    await waitFor('hash の計算', () => gate.calls.waiting === 1);
    await userOf(await api.disable(user.id, 1));
    gate.open();

    expect(await errorCode(await set)).toBe('password_link_invalid');
    expect(await credentialsOf(user.id)).toEqual([]);
    const sessions = await (
      await cluster.ops(cluster.env.names.controlDatabase)
    ).query('SELECT 1 FROM sessions WHERE user_id = $1', [user.id]);
    expect(sessions.rowCount).toBe(0);
  });
});

describe('無効化と、worker の送信の job', () => {
  async function prepare() {
    const { fixture, api, hasher } = await setup();
    const user = await addUser(tenant, { hasher });
    const disable = () => api.disable(user.id, 1);
    const job = () => runLinkJob(cluster, tenant, user.id, fixture.clock.now);
    return { fixture, user, disable, job };
  }

  it('無効化が先なら、job は送らない', async () => {
    const { user, disable, job } = await prepare();

    const [disabled, sent] = await overlap(user.id, disable, job);

    expect(disabled.status).toBe(200);
    expect(sent).toEqual([]);
    expect(await tokensOf(user.id)).toEqual([]);
  });

  it('job が先なら、送ったリンクは無効化で使えなくなる', async () => {
    const { fixture, user, disable, job } = await prepare();

    const [sent, disabled] = await overlap(user.id, job, disable);

    expect(disabled.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(await tokensOf(user.id)).toEqual([]);
    const set = await setRequest(fixture, tenant.code, tokenIn(sent[0]?.text ?? ''));
    expect(await errorCode(set)).toBe('password_link_invalid');
  });
});
