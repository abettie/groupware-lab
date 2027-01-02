// テナント管理者によるユーザーの管理を、本物の DB と createApp + createAuth で確かめる
import { randomUUID } from 'node:crypto';
import type { UserListOutput, UserOutput } from '@groupware-lab/contract/user';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantJobs } from '../../src/entry/jobs.ts';
import { addUser, fakeHasher, PASSWORD, type AuthFixture } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { snapshot } from '../support/isolation.ts';
import {
  auditRows,
  errorCode,
  issueToken,
  NEW_PASSWORD,
  passwordFixture,
  setRequest,
  tokenIn,
} from '../support/password.ts';
import {
  newUserInput,
  queued,
  runLinkJob,
  runNoticeJobs,
  runResetJob,
  signedIn,
  userApi,
  userOf,
  type Admin,
} from '../support/user-admin.ts';
import { holdUserChangeLock, waitForLockWaiters } from '../support/user-change-lock.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let fixture: AuthFixture;
let admin: Admin;
let api: ReturnType<typeof userApi>;
const { hasher } = fakeHasher();

beforeAll(async () => {
  const created = await createTestTenants(2, { tenant: tenantJobs });
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  // 同時の request が、認証の接続を待ち合わないようにする
  fixture = passwordFixture(cluster, { hasher, control: cluster.openControl(4) });
  admin = await signedIn(fixture, a, hasher, { roles: ['tenant_admin'] });
  api = userApi(fixture, () => admin);
});

afterAll(() => cluster.close());

const now = () => fixture.clock.now;
const active = (options: Parameters<typeof addUser>[1] = {}, tenant = a) =>
  addUser(tenant, { hasher, ...options });
const get = async (id: string) => userOf(await api.send('GET', `/api/users/${id}`));
const meStatus = async (cookie: string) =>
  (await fixture.send('GET', '/api/me', { cookie })).status;
const failure = async (response: Response) => [response.status, await errorCode(response)];
const actionsOf = async (userId: string) =>
  (await auditRows(a.ops, userId)).map((row) => row.action);

/** 両方のテナントの DB と job が変わらないことを確かめて、応答を返す */
async function unchanged(request: () => Promise<Response>) {
  const state = () =>
    Promise.all(
      [a, b].map(async ({ ops }) => {
        const jobs = await ops.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM pgboss.job',
        );
        return [await snapshot(ops), jobs.rows[0]?.count];
      }),
    );
  const before = await state();
  const response = await request();
  expect(await state()).toEqual(before);
  return response;
}

describe('登録と招待', () => {
  it('招待中で登録し、招待から設定してログインできる。設定で version が増える', async () => {
    const input = newUserInput();

    const response = await api.create({
      ...input,
      loginId: input.loginId.toUpperCase(),
      phoneNumber: ' 03-1234-5678 ',
    });

    expect(response.status).toBe(201);
    const created = (await response.json()) as UserOutput;
    expect(created).toEqual({
      ...input,
      id: expect.any(String) as string,
      phoneNumber: '03-1234-5678',
      status: 'invited',
      roles: [],
      sharesEmail: false,
      createdAt: now().toISOString(),
      version: 1,
    });
    expect(await auditRows(a.ops, created.id)).toEqual([
      {
        action: 'user.created',
        actor_type: 'user',
        detail: { ...input, phoneNumber: '03-1234-5678' },
      },
    ]);
    expect(await queued(a, 'auth.password_link', { userId: created.id })).toHaveLength(1);

    const [mail] = await runLinkJob(cluster, a, created.id, now());

    expect(mail?.to).toBe(input.email);
    expect(mail?.text).toContain(input.loginId);
    const set = await setRequest(fixture, a.code, tokenIn(mail?.text ?? ''));
    expect(set.status).toBe(204);
    const login = { tenantCode: a.code, loginId: input.loginId, password: NEW_PASSWORD };
    expect((await fixture.login(login)).status).toBe(204);
    expect(await get(created.id)).toMatchObject({ status: 'active', version: 2 });
    // 招待中に読んだ version では、宛先を直せない
    const stale = await unchanged(() =>
      api.update(created.id, { version: 1, email: 'other@test.example' }),
    );
    expect(await failure(stale)).toEqual([409, 'version_conflict']);
  });

  it('再設定のリンクでの設定は、version を増やさない', async () => {
    const user = await active();

    await setRequest(fixture, a.code, await issueToken(cluster, a, user, now()));

    expect((await get(user.id)).version).toBe(1);
  });

  it('電話番号は省ける。監査ログにも入れない', async () => {
    const input = newUserInput();

    const created = await userOf(await api.create(input));

    expect(created.phoneNumber).toBeNull();
    expect((await auditRows(a.ops, created.id))[0]?.detail).toEqual(input);
  });

  it('使われているログイン ID は 409。無効な人の ID と、大文字でも同じ', async () => {
    const taken = await active({ disabled: true });

    const response = await unchanged(() =>
      api.create({ ...newUserInput(), loginId: taken.loginId.toUpperCase() }),
    );

    expect(await failure(response)).toEqual([409, 'login_id_taken']);
  });

  it('別のテナントと同じログイン ID は使える', async () => {
    const other = await active({}, b);

    const response = await api.create({ ...newUserInput(), loginId: other.loginId });

    expect(response.status).toBe(201);
  });
});

describe('入力と認可', () => {
  it.each(['roles', 'role', 'loginId', 'disabledAt', 'tenantId', 'id', 'status'])(
    '変更の %s は 400',
    async (key) => {
      const user = await active();
      const value = key === 'roles' ? ['tenant_admin'] : 'tenant_admin';

      const response = await unchanged(() =>
        api.update(user.id, { version: 1, displayName: 'x', [key]: value }),
      );

      expect(response.status).toBe(400);
    },
  );

  it.each(['roles', 'role', 'disabledAt', 'tenantId', 'id', 'status'])(
    '登録の %s は 400',
    async (key) => {
      const response = await unchanged(() => api.create({ ...newUserInput(), [key]: 'x' }));

      expect(response.status).toBe(400);
    },
  );

  it('状態の変更の余分な項目と、大きすぎる version は 400', async () => {
    const user = await active();

    for (const body of [{ version: 1, disabledAt: null }, { version: 2 ** 31 }]) {
      const path = `/api/users/${user.id}/disable`;
      expect((await unchanged(() => api.send('POST', path, body))).status).toBe(400);
    }
    const roles = await unchanged(() =>
      api.send('PUT', `/api/users/${user.id}/roles`, { roles: [], version: 2 ** 31 }),
    );
    expect(roles.status).toBe(400);
  });

  it('自分は無効化、再有効化、送信、メールアドレスの変更ができない(ID が大文字でも)', async () => {
    for (const id of [admin.id.toLowerCase(), admin.id.toUpperCase()]) {
      const requests = [
        () => api.disable(id, 1),
        () => api.enable(id, 1),
        () => api.sendLink(id),
        () => api.update(id, { version: 1, email: 'changed@test.example' }),
        () => api.update(id, { version: 1, email: `${admin.loginId}@TEST.example` }),
      ];
      for (const request of requests) expect((await unchanged(request)).status).toBe(403);
    }
  });

  it('自分の氏名と電話番号は変えられる', async () => {
    const self = await signedIn(fixture, a, hasher, { roles: ['tenant_admin'] });
    const { email } = await get(self.id);

    const changed = await userOf(
      await api.update(
        self.id.toUpperCase(),
        { version: 1, displayName: '新しい名前', phoneNumber: '100', email },
        self,
      ),
    );

    expect(changed).toMatchObject({ displayName: '新しい名前', phoneNumber: '100', version: 2 });
    expect(await actionsOf(self.id)).toContain('user.updated');
    expect(await actionsOf(self.id)).not.toContain('user.email_changed');
  });

  it('いないユーザーと別のテナントのユーザーは 404', async () => {
    const other = await active({}, b);

    for (const id of [randomUUID(), other.id]) {
      const requests = [
        () => api.send('GET', `/api/users/${id}`),
        () => api.update(id, { version: 1 }),
        () => api.disable(id, 1),
        () => api.enable(id, 1),
        () => api.sendLink(id),
      ];
      for (const request of requests) expect((await unchanged(request)).status).toBe(404);
    }
  });
});

describe('変更', () => {
  it('変えた項目だけを記録し、null の電話番号は消す', async () => {
    const user = await active();
    const first = await userOf(await api.update(user.id, { version: 1, phoneNumber: '200' }));

    const cleared = await userOf(
      await api.update(user.id, { version: first.version, phoneNumber: null }),
    );

    expect(cleared).toMatchObject({ phoneNumber: null, version: 3 });
    expect(cleared.displayName).toBe(`name ${user.loginId}`);
    expect((await auditRows(a.ops, user.id)).map((row) => row.detail)).toEqual([
      { phoneNumber: { before: null, after: '200' } },
      { phoneNumber: { before: '200', after: null } },
    ]);
  });

  it('氏名とメールアドレスを同時に変えると、両方を記録する', async () => {
    const user = await active();

    await userOf(
      await api.update(user.id, {
        version: 1,
        displayName: '改名',
        email: `new-${user.loginId}@test.example`,
      }),
    );

    expect(await actionsOf(user.id)).toEqual(['user.updated', 'user.email_changed']);
  });

  it('値が変わらなければ、version も記録も増やさない', async () => {
    const user = await active();
    const { email, displayName } = await get(user.id);

    for (const body of [{ version: 1 }, { version: 1, email, displayName, phoneNumber: '' }]) {
      const response = await unchanged(() => api.update(user.id, body));
      expect(await userOf(response)).toMatchObject({ version: 1 });
    }
  });

  it('古い version は 409', async () => {
    const user = await active();
    await api.update(user.id, { version: 1, displayName: '一度目' });

    const response = await unchanged(() =>
      api.update(user.id, { version: 1, displayName: '二度目' }),
    );

    expect(await failure(response)).toEqual([409, 'version_conflict']);
  });
});

describe('メールアドレスの変更', () => {
  const newEmail = () => `new-${randomUUID()}@test.example`;

  async function expectNotice(
    userId: string,
    previous: string,
    hidden: readonly string[],
  ): Promise<void> {
    const sent = await runNoticeJobs(cluster, a, userId, now());

    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe(previous);
    for (const value of hidden) expect(sent[0]?.text).not.toContain(value);
  }

  it('有効な人は、リンクが使えなくなり、前の宛先に知らせる', async () => {
    const user = await active();
    const token = await issueToken(cluster, a, user, now());
    const email = newEmail();
    const previous = (await get(user.id)).email;

    await userOf(await api.update(user.id, { version: 1, email }));

    const set = await setRequest(fixture, a.code, token);
    expect(await errorCode(set)).toBe('password_link_invalid');
    await expectNotice(user.id, previous, [email, user.loginId, admin.loginId]);
    expect(await queued(a, 'auth.password_link', { userId: user.id })).toHaveLength(0);
    // 今のパスワードは使い続けられる
    expect((await fixture.login(user)).status).toBe(204);
  });

  it('無効にしてから変えても、前の宛先に知らせる', async () => {
    const user = await active();
    const previous = (await get(user.id)).email;
    await userOf(await api.disable(user.id, 1));

    await userOf(await api.update(user.id, { version: 2, email: newEmail() }));

    await expectNotice(user.id, previous, []);
  });

  it('招待中の人は、新しい宛先に招待を送り、前の宛先には知らせない', async () => {
    const input = newUserInput();
    const created = await userOf(await api.create(input));
    const token = await issueToken(cluster, a, created, now());
    const email = newEmail();

    await userOf(await api.update(created.id, { version: 1, email }));

    const set = await setRequest(fixture, a.code, token);
    expect(await errorCode(set)).toBe('password_link_invalid');
    expect(await runNoticeJobs(cluster, a, created.id, now())).toEqual([]);
    expect(await queued(a, 'auth.password_link', { userId: created.id })).toHaveLength(2);
    const [mail] = await runLinkJob(cluster, a, created.id, now());
    expect(mail?.to).toBe(email);
  });

  it('大文字と小文字だけの違いも、変更として扱う', async () => {
    const user = await active();
    const previous = (await get(user.id)).email;

    const changed = await userOf(
      await api.update(user.id, { version: 1, email: previous.toUpperCase() }),
    );

    expect(changed).toMatchObject({ email: previous.toUpperCase(), version: 2 });
    await expectNotice(user.id, previous, []);
  });
});

describe('無効化と再有効化', () => {
  it('session、ログイン、リンク、待っている job が使えず、再び有効にしても戻らない', async () => {
    const user = await active({ roles: ['announcer'] });
    const cookies = [await fixture.signIn(user), await fixture.signIn(user)];
    const token = await issueToken(cluster, a, user, now());
    expect((await api.sendLink(user.id)).status).toBe(202);

    const disabled = await userOf(await api.disable(user.id, 1));

    expect(disabled).toMatchObject({ status: 'disabled', version: 2, roles: ['announcer'] });
    for (const cookie of cookies) expect(await meStatus(cookie)).toBe(401);
    expect((await fixture.login(user)).status).toBe(401);
    const set = await setRequest(fixture, a.code, token);
    expect(await errorCode(set)).toBe('password_link_invalid');
    expect(await runLinkJob(cluster, a, user.id, now())).toEqual([]);
    expect(await runResetJob(cluster, a, user.loginId, now())).toEqual([]);
    const link = await unchanged(() => api.sendLink(user.id));
    expect(await failure(link)).toEqual([409, 'invalid_state']);
    const again = await unchanged(() => api.disable(user.id, 2));
    expect(await failure(again)).toEqual([409, 'invalid_state']);
    const stale = await unchanged(() => api.enable(user.id, 1));
    expect(await failure(stale)).toEqual([409, 'version_conflict']);

    const enabled = await userOf(await api.enable(user.id, 2));

    expect(enabled).toMatchObject({ status: 'active', version: 3, roles: ['announcer'] });
    for (const cookie of cookies) expect(await meStatus(cookie)).toBe(401);
    const reused = await setRequest(fixture, a.code, token);
    expect(await errorCode(reused)).toBe('password_link_invalid');
    expect((await fixture.login({ ...user, password: PASSWORD })).status).toBe(204);
    expect(await actionsOf(user.id)).toEqual(
      expect.arrayContaining(['user.disabled', 'user.enabled']),
    );
  });

  it('招待中の人の初回のリンクも使えなくなり、招待中に戻る', async () => {
    const created = await userOf(await api.create(newUserInput()));
    const token = await issueToken(cluster, a, created, now());
    await userOf(await api.disable(created.id, 1));

    const enabled = await userOf(await api.enable(created.id, 2));

    expect(enabled.status).toBe('invited');
    const set = await setRequest(fixture, a.code, token);
    expect(await errorCode(set)).toBe('password_link_invalid');
    // 再有効化では、新しい job を登録しない
    expect(await queued(a, 'auth.password_link', { userId: created.id })).toHaveLength(1);
  });

  it('有効な人の再有効化は 409', async () => {
    const user = await active();

    const response = await unchanged(() => api.enable(user.id, 1));

    expect(await failure(response)).toEqual([409, 'invalid_state']);
  });
});

describe('同時の変更', () => {
  const activeAdmins = async () =>
    (
      await a.ops.query<{ id: string }>(
        `SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id
         WHERE r.role = 'tenant_admin' AND u.disabled_at IS NULL`,
      )
    ).rows.map((row) => row.id);

  /** 2 人だけを管理者にして、互いへの操作を同時に実行する */
  async function race(
    first: (other: Admin, self: Admin) => Promise<Response>,
    second: (other: Admin, self: Admin) => Promise<Response>,
  ) {
    await a.ops.query('DELETE FROM user_roles');
    const one = await signedIn(fixture, a, hasher, { roles: ['tenant_admin'] });
    const two = await signedIn(fixture, a, hasher, { roles: ['tenant_admin'] });
    const holder = await holdUserChangeLock(cluster, a);
    const requests = Promise.all([first(two, one), second(one, two)]);
    await waitForLockWaiters(holder, 2);
    await holder.query('COMMIT');
    const responses = await requests;
    const remaining = await activeAdmins();
    // 後のテストのために、管理者を戻す
    await a.ops.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'tenant_admin')`, [
      admin.id,
    ]);
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(1);
    expect(remaining).toEqual([statuses[0] === 200 ? one.id : two.id]);
    return statuses.find((status) => status !== 200);
  }

  it('互いを同時に無効にしても、1 人は残る', async () => {
    const disable = (other: Admin, self: Admin) => api.disable(other.id, 1, self);

    expect(await race(disable, disable)).toBe(401);
  });

  it('無効化とロールの変更が同時でも、1 人は残る', async () => {
    const rejected = await race(
      (other, self) => api.disable(other.id, 1, self),
      (other, self) =>
        api.send('PUT', `/api/users/${other.id}/roles`, { roles: [], version: 1 }, self),
    );

    expect([401, 403]).toContain(rejected);
  });

  const operations: [string, (id: string, by: Admin) => Promise<Response>][] = [
    ['登録', (_, by) => api.create(newUserInput(), by)],
    ['変更', (id, by) => api.update(id, { version: 1, displayName: 'x' }, by)],
    ['送信', (id, by) => api.sendLink(id, by)],
    ['無効化', (id, by) => api.disable(id, 1, by)],
  ];
  const changes: [string, number, string][] = [
    ['無効になった', 401, 'UPDATE users SET disabled_at = now() WHERE id = $1'],
    ['権限を失った', 403, 'DELETE FROM user_roles WHERE user_id = $1'],
  ];

  describe.each(changes)('待つ間に操作する人が%s場合', (_, status, change) => {
    it.each(operations)('%sは何も変えない', async (_name, operation) => {
      const actor = await signedIn(fixture, a, hasher, { roles: ['tenant_admin'] });
      const target = await active();
      const holder = await holdUserChangeLock(cluster, a);
      const state = async () => {
        const result = await a.ops.query<{ text: string }>(
          `SELECT concat((SELECT count(*) FROM users), (SELECT count(*) FROM audit_logs),
             (SELECT count(*) FROM pgboss.job),
             (SELECT row_to_json(u) FROM users u WHERE id = $1)) AS text`,
          [target.id],
        );
        return result.rows[0]?.text;
      };
      const before = await state();

      const request = operation(target.id, actor);
      await waitForLockWaiters(holder, 1);
      await holder.query(change, [actor.id]);
      await holder.query('COMMIT');

      expect((await request).status).toBe(status);
      expect(await state()).toEqual(before);
    });
  });
});

describe('一覧と詳細', () => {
  const list = async (query: Record<string, string>) => {
    const response = await api.send('GET', `/api/users?${new URLSearchParams(query).toString()}`);
    expect(response.status).toBe(200);
    return (await response.json()) as UserListOutput;
  };
  const idsOf = async (query: Record<string, string>) =>
    (await list(query)).items.map((user) => user.id);
  const rename = (id: string, column: 'display_name' | 'email', value: string) =>
    a.ops.query(`UPDATE users SET ${column} = $2 WHERE id = $1`, [id, value]);

  it('ログイン ID の順で、続きの取得に重複と抜けがない', async () => {
    const prefix = `page-${randomUUID().slice(0, 8)}`;
    const loginIds = ['a', 'a.b', 'a-b', 'a_b', 'ab', 'b', 'c'].map((s) => `${prefix}${s}`);
    for (const loginId of loginIds) await active({ loginId });

    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ q: prefix, limit: '3', ...(cursor && { cursor }) });
      seen.push(...page.items.map((user) => user.loginId));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);

    const whole = await list({ q: prefix });
    expect(whole.nextCursor).toBeNull();
    expect(seen).toEqual(whole.items.map((user) => user.loginId));
    expect(seen.toSorted()).toEqual(loginIds.toSorted());
  });

  it('%、_、\\ は文字として探し、大文字と小文字は区別しない', async () => {
    const mark = randomUUID().slice(0, 8);
    const percent = await active();
    const plain = await active();
    const backslash = await active();
    await rename(percent.id, 'display_name', `${mark}100%Rate`);
    await rename(plain.id, 'display_name', `${mark}100xrate`);
    await rename(backslash.id, 'email', `${mark}@test.example`);
    await rename(backslash.id, 'display_name', `${mark}a\\b`);

    expect(await idsOf({ q: `${mark}100%` })).toEqual([percent.id]);
    expect(await idsOf({ q: `${mark}100_` })).toEqual([]);
    expect(await idsOf({ q: `${mark}A\\B` })).toEqual([backslash.id]);
    expect(await idsOf({ q: `${mark}@TEST` })).toEqual([backslash.id]);
    expect(await idsOf({ q: `${mark}100xRATE` })).toEqual([plain.id]);
    expect(await idsOf({ q: plain.loginId.toUpperCase() })).toEqual([plain.id]);
  });

  it('空の検索語は、指定なしと同じ', async () => {
    expect(await idsOf({ q: '  ' })).toEqual(await idsOf({}));
  });

  it('状態で絞り込み、追加のロールは正規の順で返す', async () => {
    const prefix = `status-${randomUUID().slice(0, 8)}`;
    const states = {
      active: await active({
        loginId: `${prefix}1`,
        roles: ['tenant_admin', 'announcer'],
      }),
      invited: await active({ loginId: `${prefix}2`, invited: true }),
      disabled: await active({ loginId: `${prefix}3`, disabled: true }),
    };
    const disabledInvited = await active({
      loginId: `${prefix}4`,
      disabled: true,
      invited: true,
    });

    expect(await idsOf({ q: prefix, status: 'active' })).toEqual([states.active.id]);
    expect(await idsOf({ q: prefix, status: 'invited' })).toEqual([states.invited.id]);
    expect(await idsOf({ q: prefix, status: 'disabled' })).toEqual([
      states.disabled.id,
      disabledInvited.id,
    ]);
    const { items } = await list({ q: prefix });
    expect(items.map((user) => [user.status, user.roles])).toEqual([
      ['active', ['announcer', 'tenant_admin']],
      ['invited', []],
      ['disabled', []],
      ['disabled', []],
    ]);
  });

  it('応答は決まった項目だけで、hash、stamp、token がない', async () => {
    const user = await active();
    await issueToken(cluster, a, user, now());
    const keys = [
      'createdAt',
      'displayName',
      'email',
      'id',
      'loginId',
      'phoneNumber',
      'roles',
      'sharesEmail',
      'status',
      'version',
    ];

    const { items } = await list({ q: user.loginId });

    expect(Object.keys(items[0] ?? {}).sort()).toEqual(keys);
    expect(Object.keys(await get(user.id)).sort()).toEqual(keys);
  });

  it('sharesEmail は、無効でないほかの人だけを数える', async () => {
    const email = `shared-${randomUUID()}@test.example`;
    const first = await active();
    const second = await active({ disabled: true });
    await rename(first.id, 'email', email);
    await rename(second.id, 'email', email.toUpperCase());

    expect((await get(first.id)).sharesEmail).toBe(false);
    // 無効な人から見ると、有効な人がいる
    expect((await get(second.id)).sharesEmail).toBe(true);

    await a.ops.query('UPDATE users SET disabled_at = NULL WHERE id = $1', [second.id]);

    expect((await get(first.id)).sharesEmail).toBe(true);
    const { items } = await list({ q: email });
    expect(items.map((user) => user.sharesEmail)).toEqual([true, true]);
  });

  it.each([
    'abc',
    Buffer.from('{"loginId":"A B"}').toString('base64url'),
    Buffer.from('{"loginId":"abc","x":1}').toString('base64url'),
  ])('壊れた cursor %s は 400', async (cursor) => {
    const response = await api.send('GET', `/api/users?cursor=${cursor}`);

    expect(response.status).toBe(400);
  });
});
