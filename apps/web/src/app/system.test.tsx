import type { MeOutput } from '@groupware-lab/contract/auth';
import type { SystemAuditLog } from '@groupware-lab/contract/system-audit';
import type { TenantOutput } from '@groupware-lab/contract/tenant';
import { QueryClient } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app.tsx';
import { meQuery } from '../features/auth/api.ts';
import {
  PROVISIONING_POLL_LIMIT_MS,
  PROVISIONING_POLL_MS,
  systemMeQuery,
} from '../features/system/api.ts';
import type { Side } from '../shared/api/query-client.ts';
import { leaveToLogin } from '../shared/auth/leave-to-login.ts';
import { setViewport } from '../shared/test/viewport.ts';

const token = 'a'.repeat(43);
const newPassword = 'my brand new passphrase';

const tenant = (over: Partial<TenantOutput> = {}): TenantOutput => ({
  id: '00000000-0000-4000-8000-00000000000a',
  code: 'alpha',
  name: 'テナント甲',
  status: 'active',
  createdAt: '2026-12-26T16:00:00.000Z',
  version: 3,
  ...over,
});

const log = (over: Partial<SystemAuditLog> = {}): SystemAuditLog => ({
  id: '00000000-0000-4000-8000-000000000101',
  occurredAt: '2026-12-26T01:00:00.000Z',
  actorType: 'system_admin',
  actorLoginId: 'operator',
  action: 'tenant.created',
  targetType: 'tenant',
  targetId: '00000000-0000-4000-8000-00000000000a',
  targetLabel: 'alpha',
  detail: { code: 'alpha', name: '<img src=x onerror=alert(1)>' },
  ipAddress: '192.0.2.1',
  ...over,
});

const apiError = (status: number, code: string, headers?: HeadersInit) =>
  Response.json({ error: { code, requestId: 'req-1' } }, { status, ...(headers && { headers }) });
const noContent = () => new Response(null, { status: 204 });
const tenants = (...items: TenantOutput[]) => Response.json({ items, nextCursor: null });
const pending = () => new Promise<Response>(() => undefined);

type Handler = () => Response | Promise<Response>;

function stubApi(overrides: Record<string, Handler> = {}) {
  const handlers: Record<string, Handler> = {
    'GET /api/system/me': () => Response.json({ loginId: 'operator' }),
    'GET /api/system/tenants': () => tenants(tenant()),
    'POST /api/system/auth/login': noContent,
    'POST /api/system/auth/logout': noContent,
    'POST /api/system/auth/password/set': noContent,
    ...overrides,
  };
  const fetchStub = vi.fn((url: string, init?: RequestInit) => {
    const handler = handlers[`${init?.method ?? 'GET'} ${url}`];
    if (!handler) throw new Error(`想定しない request: ${url}`);
    return Promise.resolve(handler());
  });
  vi.stubGlobal('fetch', fetchStub);
  const calls = (key: string) =>
    fetchStub.mock.calls.filter(([url, init]) => `${init?.method ?? 'GET'} ${url}` === key);
  const bodies = (key: string): unknown[] =>
    calls(key).map(([, init]) => JSON.parse(init?.body as string) as unknown);
  return { calls, bodies };
}

function show(path: string) {
  window.history.replaceState(null, '', path);
  render(<App />);
  return userEvent.setup();
}

const currentUrl = () => `${window.location.pathname}${window.location.hash}`;
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}( \\*)?$`));
const button = (name: string) => screen.findByRole('button', { name });
const heading = (name: string) => screen.findByRole('heading', { name });

type User = ReturnType<typeof userEvent.setup>;

async function logIn(user: User) {
  await button('ログイン');
  await user.type(field('ログイン ID'), 'Operator');
  await user.type(field('パスワード'), 'correct horse battery');
  await user.click(await button('ログイン'));
}

beforeEach(() => {
  setViewport('desktop');
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('システム管理者のログイン', () => {
  it('テナントコードの欄がなく、成功したらテナント管理に移る', async () => {
    const { bodies } = stubApi();
    const user = show('/system/login');
    await heading('システム管理者のログイン');
    expect(screen.queryByLabelText(/テナントコード/)).toBeNull();

    await logIn(user);

    expect(await screen.findByText('テナント甲')).toBeDefined();
    expect(currentUrl()).toBe('/system/tenants');
    expect(bodies('POST /api/system/auth/login')).toEqual([
      { loginId: 'operator', password: 'correct horse battery' },
    ]);
  });

  it.each([
    [apiError(401, 'invalid_credentials'), 'ログインできませんでした'],
    [apiError(429, 'rate_limited', { 'Retry-After': '90' }), '約 2 分後'],
    [apiError(503, 'unavailable'), '現在ご利用いただけません'],
  ])('失敗を表示し、パスワードを空にする', async (response, message) => {
    stubApi({ 'POST /api/system/auth/login': () => response });
    const user = show('/system/login');

    await logIn(user);

    expect((await screen.findByRole('alert')).textContent).toContain(message);
    expect((field('パスワード') as HTMLInputElement).value).toBe('');
    expect(currentUrl()).toBe('/system/login');
  });
});

describe('401 の移り先', () => {
  it('システム管理の画面は、システムのログインに移り、元の画面へ戻る', async () => {
    let loggedIn = false;
    stubApi({
      'GET /api/system/me': () =>
        loggedIn ? Response.json({ loginId: 'operator' }) : apiError(401, 'unauthenticated'),
      'POST /api/system/auth/login': () => {
        loggedIn = true;
        return noContent();
      },
      'GET /api/system/audit-logs': () => Response.json({ items: [], nextCursor: null }),
    });
    const user = show('/system/audit-logs');
    await heading('システム管理者のログイン');
    expect(currentUrl()).toBe('/system/login');

    await logIn(user);

    expect(await heading('監査ログ')).toBeDefined();
    expect(currentUrl()).toBe('/system/audit-logs');
  });

  it('符号化した path でも、システムのログインに移る', async () => {
    stubApi({ 'GET /api/system/me': () => apiError(401, 'unauthenticated') });
    show('/%73ystem/tenants');

    await heading('システム管理者のログイン');
    expect(currentUrl()).toBe('/system/login');
  });

  it('テナントの画面は、テナントのログインに移る', async () => {
    stubApi({ 'GET /api/me': () => apiError(401, 'unauthenticated') });
    show('/me');

    await waitFor(() => {
      expect(currentUrl()).toBe('/login');
    });
  });
});

describe('システム管理者のパスワードの設定', () => {
  it('token を URL と履歴から消し、設定するとログイン画面に移る', async () => {
    const { bodies } = stubApi();
    const user = show(`/system/password/set#token=${token}`);
    await button('パスワードを設定');
    await waitFor(() => {
      expect(currentUrl()).toBe('/system/password/set');
    });
    expect(JSON.stringify(window.history.state)).not.toContain(token);
    expect(JSON.stringify(window.localStorage)).not.toContain(token);

    await user.type(field('新しいパスワード'), newPassword);
    await user.click(await button('パスワードを設定'));

    await waitFor(() => {
      expect(currentUrl()).toBe('/system/login');
    });
    expect(bodies('POST /api/system/auth/password/set')).toEqual([{ token, newPassword }]);
  });

  it('使えないリンクは、運用者への依頼を案内する', async () => {
    stubApi({
      'POST /api/system/auth/password/set': () => apiError(409, 'password_link_invalid'),
    });
    const user = show(`/system/password/set#token=${token}`);
    await button('パスワードを設定');

    await user.type(field('新しいパスワード'), newPassword);
    await user.click(await button('パスワードを設定'));

    expect((await screen.findByRole('alert')).textContent).toContain('運用者にメールの再送を依頼');
  });

  it.each(['/system/password/set', '/system/password/set#token=short'])(
    '%s は案内を出す',
    async (path) => {
      stubApi();
      show(path);

      expect(await screen.findByText(/運用者にメールの再送を依頼してください/)).toBeDefined();
      expect(screen.queryByRole('button', { name: 'パスワードを設定' })).toBeNull();
    },
  );
});

describe('システム管理の枠', () => {
  it('管理者を読むまで、中の画面を描画しない', () => {
    const { calls } = stubApi({ 'GET /api/system/me': pending });
    show('/system/tenants');

    expect(screen.getByRole('status').textContent).toBe('読み込んでいます');
    expect(screen.queryByRole('heading', { name: 'テナント管理' })).toBeNull();
    expect(calls('GET /api/system/tenants')).toHaveLength(0);
  });

  it('メニューと logo の link を出し、ログアウトするとログイン画面に移る', async () => {
    const { calls } = stubApi();
    const user = show('/system/tenants');
    await screen.findByText('テナント甲');
    const links = within(screen.getByRole('navigation')).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['テナント管理', '監査ログ']);
    expect(screen.getByRole('link', { name: 'groupware-lab' }).getAttribute('href')).toBe(
      '/system/tenants',
    );

    await user.click(await button('operator'));
    // jsdom は layout がないため、popover は隠れた扱いになる
    await user.click(await screen.findByRole('menuitem', { name: 'ログアウト', hidden: true }));

    await heading('システム管理者のログイン');
    expect(calls('POST /api/system/auth/logout')).toHaveLength(1);
    expect(screen.queryByText('テナント甲')).toBeNull();
  });
});

describe('テナントの一覧', () => {
  it('状態と日本時間の作成日を出し、作成待ちの行には操作を出さない', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: Date.parse(tenant().createdAt) });
    stubApi({
      'GET /api/system/tenants': () =>
        tenants(
          tenant(),
          tenant({ id: tenant().id.replace('a', 'b'), name: '乙', status: 'suspended' }),
          tenant({ id: tenant().id.replace('a', 'c'), name: '丙', status: 'provisioning' }),
        ),
    });
    show('/system/tenants');
    await screen.findByText('テナント甲');

    expect(screen.getByRole('button', { name: '「テナント甲」を停止' })).toBeDefined();
    expect(screen.getByRole('button', { name: '「乙」を再開' })).toBeDefined();
    expect(screen.queryByRole('button', { name: /「丙」/ })).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('招待メールが届きます');
    expect(screen.getAllByText('2026/12/27(日)')).toHaveLength(3);
  });

  it('作成待ちがある間だけ、読み直す', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: Date.parse(tenant().createdAt) });
    let status: TenantOutput['status'] = 'provisioning';
    const { calls } = stubApi({
      'GET /api/system/tenants': () => tenants(tenant({ status })),
    });
    show('/system/tenants');
    await screen.findByText('作成待ち');
    status = 'active';

    await vi.advanceTimersByTimeAsync(PROVISIONING_POLL_MS);
    await screen.findByText('利用中');
    const count = calls('GET /api/system/tenants').length;
    await vi.advanceTimersByTimeAsync(PROVISIONING_POLL_MS * 3);

    expect(calls('GET /api/system/tenants')).toHaveLength(count);
  });

  it('作成から時間がたった作成待ちは、読み直しを止めて文を変える', async () => {
    const createdAt = Date.parse(tenant().createdAt);
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      now: createdAt + PROVISIONING_POLL_LIMIT_MS - PROVISIONING_POLL_MS * 1.5,
    });
    const { calls } = stubApi({
      'GET /api/system/tenants': () => tenants(tenant({ status: 'provisioning' })),
    });
    show('/system/tenants');
    await screen.findByText(/自動で更新されます/);

    await vi.advanceTimersByTimeAsync(PROVISIONING_POLL_MS * 2);
    await screen.findByText(/時間がかかっています/);
    expect(screen.queryByText(/自動で更新されます/)).toBeNull();
    const count = calls('GET /api/system/tenants').length;
    expect(count).toBeGreaterThan(1);
    await vi.advanceTimersByTimeAsync(PROVISIONING_POLL_MS * 3);

    expect(calls('GET /api/system/tenants')).toHaveLength(count);
  });

  it('最初から古い作成待ちだけなら、読み直さない', async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      now: Date.parse(tenant().createdAt) + PROVISIONING_POLL_LIMIT_MS,
    });
    const { calls } = stubApi({
      'GET /api/system/tenants': () => tenants(tenant({ status: 'provisioning' })),
    });
    show('/system/tenants');

    expect(await screen.findByText(/画面を再読み込みすると/)).toBeDefined();
    expect(screen.queryByText(/自動で更新されます/)).toBeNull();
    await vi.advanceTimersByTimeAsync(PROVISIONING_POLL_MS * 3);
    expect(calls('GET /api/system/tenants')).toHaveLength(1);
  });
});

describe('テナントの作成', () => {
  const create = 'POST /api/system/tenants';
  const input = {
    code: 'beta',
    name: '乙社',
    initialAdmin: { displayName: '管理 花子', loginId: 'admin', email: 'admin@example.com' },
  };

  async function fillForm(user: User) {
    await user.click(await button('テナントを作成'));
    await screen.findByRole('dialog');
    await user.type(field('テナントコード'), 'Beta');
    await user.type(field('テナント名'), input.name);
    await user.type(field('氏名'), input.initialAdmin.displayName);
    await user.type(field('ログイン ID'), 'Admin');
    await user.type(field('メールアドレス'), input.initialAdmin.email);
    await user.click(await button('作成する'));
  }

  it('入力の誤りは、確認を出さずに欄に表示する', async () => {
    const { calls } = stubApi();
    const user = show('/system/tenants');
    await user.click(await button('テナントを作成'));
    await screen.findByRole('dialog');
    expect(screen.getByText(/画面からは直せません/)).toBeDefined();

    await user.click(await button('作成する'));

    expect((await screen.findAllByText('入力してください')).length).toBeGreaterThan(0);
    expect(screen.queryByText('この内容で作成しますか')).toBeNull();
    expect(calls(create)).toHaveLength(0);
  });

  it('コードとメールアドレスを確かめてから、1 回だけ送る', async () => {
    const { bodies, calls } = stubApi({ [create]: pending });
    const user = show('/system/tenants');
    await fillForm(user);
    const confirm = await screen.findByRole('dialog', { name: 'この内容で作成しますか' });
    expect(confirm.textContent).toContain('beta');
    expect(confirm.textContent).toContain('ログイン ID: admin');
    expect(confirm.textContent).toContain('admin@example.com');
    expect(calls(create)).toHaveLength(0);

    await user.dblClick(within(confirm).getByRole('button', { name: 'この内容で作成する' }));

    await waitFor(() => {
      expect(bodies(create)).toEqual([input]);
    });
  });

  it('確認でやめると送らず、入力は残る', async () => {
    const { calls } = stubApi();
    const user = show('/system/tenants');
    await fillForm(user);
    const confirm = await screen.findByRole('dialog', { name: 'この内容で作成しますか' });

    await user.click(within(confirm).getByRole('button', { name: 'キャンセル' }));

    await waitFor(() => {
      expect(screen.queryByText('この内容で作成しますか')).toBeNull();
    });
    expect(calls(create)).toHaveLength(0);
    expect((field('テナント名') as HTMLInputElement).value).toBe(input.name);
    // 未保存のまま閉じると、確認が出る
    await user.click(screen.getByRole('button', { name: 'キャンセル' }));
    expect(await screen.findByRole('dialog', { name: '入力中の内容を破棄しますか' })).toBeDefined();
  });

  it('成功したら閉じて、一覧を読み直す', async () => {
    const items = [tenant()];
    stubApi({
      'GET /api/system/tenants': () => tenants(...items),
      [create]: () => {
        items.push(tenant({ id: tenant().id.replace('a', 'b'), name: input.name }));
        return Response.json(items[1], { status: 201 });
      },
    });
    const user = show('/system/tenants');
    await fillForm(user);

    await user.click(await button('この内容で作成する'));

    expect(await screen.findByText(/作成を受け付けました/)).toBeDefined();
    expect(await screen.findByText(input.name)).toBeDefined();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('コードの重複は、コードの欄に表示する', async () => {
    stubApi({ [create]: () => apiError(409, 'tenant_code_taken') });
    const user = show('/system/tenants');
    await fillForm(user);

    await user.click(await button('この内容で作成する'));

    expect(await screen.findByText('このテナントコードは、すでに使われています')).toBeDefined();
    expect(field('テナントコード').getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('停止と再開', () => {
  it.each([
    ['active', '停止', 'suspend', '停止する', 'ログイン中の人も含めて'],
    ['suspended', '再開', 'resume', '再開する', 'また使えるようになります'],
  ] as const)(
    '%s は、確認してから version を送る',
    async (status, label, path, confirm, effect) => {
      const key = `POST /api/system/tenants/${tenant().id}/${path}`;
      const { bodies, calls } = stubApi({
        'GET /api/system/tenants': () => tenants(tenant({ status })),
        [key]: () => Response.json(tenant({ version: 4 })),
      });
      const user = show('/system/tenants');

      await user.click(await button(`「テナント甲」を${label}`));
      const dialog = await screen.findByRole('dialog');
      expect(dialog.textContent).toContain(effect);
      expect(calls(key)).toHaveLength(0);
      await user.click(within(dialog).getByRole('button', { name: confirm }));

      await waitFor(() => {
        expect(bodies(key)).toEqual([{ version: 3 }]);
      });
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    },
  );

  it.each(['version_conflict', 'invalid_state'])(
    '%s は、dialog に表示して一覧を読み直す',
    async (code) => {
      const { calls } = stubApi({
        [`POST /api/system/tenants/${tenant().id}/suspend`]: () => apiError(409, code),
      });
      const user = show('/system/tenants');
      await user.click(await button('「テナント甲」を停止'));

      await user.click(await button('停止する'));

      expect((await screen.findByRole('alert')).textContent).toContain('閉じて、一覧の状態を確認');
      expect(calls('GET /api/system/tenants')).toHaveLength(2);
    },
  );
});

describe('監査ログ', () => {
  it('値を text で表示し、続きを cursor で読む', async () => {
    const { calls } = stubApi({
      'GET /api/system/audit-logs': () => Response.json({ items: [log()], nextCursor: 'abc' }),
      'GET /api/system/audit-logs?cursor=abc': () =>
        Response.json({
          items: [
            log({
              id: '00000000-0000-4000-8000-000000000102',
              actorType: 'ops',
              actorLoginId: null,
              action: 'future.action',
              targetType: null,
              targetId: null,
              targetLabel: null,
              detail: { unknownKey: 'x', failed: false, constructor: 'y' },
              ipAddress: null,
            }),
          ],
          nextCursor: null,
        }),
    });
    const user = show('/system/audit-logs');

    expect(await screen.findByText('テナントの作成')).toBeDefined();
    expect(screen.getByText('システム管理者 operator')).toBeDefined();
    expect(screen.getByText('名前: <img src=x onerror=alert(1)>')).toBeDefined();
    expect(document.querySelector('main img')).toBeNull();

    await user.click(await button('さらに表示'));

    expect(await screen.findByText('future.action')).toBeDefined();
    expect(screen.getByText('unknownKey: x')).toBeDefined();
    expect(screen.getByText('constructor: y')).toBeDefined();
    expect(screen.getByText('失敗の有無: なし')).toBeDefined();
    expect(calls('GET /api/system/audit-logs?cursor=abc')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'さらに表示' })).toBeNull();
  });
});

describe('テナントとシステムの cache', () => {
  const tenantData = ['bbs', 'posts'];
  const systemData = ['system', 'tenants'];

  function filled() {
    const client = new QueryClient();
    client.setQueryData(tenantData, 'tenant');
    client.setQueryData(systemData, 'system');
    return client;
  }
  const kept = (client: QueryClient) =>
    [tenantData, systemData].map((key) => client.getQueryData(key));

  it('システム管理者が替わると、システム側だけを消す', async () => {
    const client = filled();
    client.setQueryData(systemMeQuery.queryKey, { loginId: 'previous' });
    stubApi();

    await client.query(systemMeQuery);

    expect(kept(client)).toEqual(['tenant', undefined]);
    expect(client.getQueryData(systemMeQuery.queryKey)).toEqual({ loginId: 'operator' });
  });

  it('テナントの利用者が替わると、テナント側だけを消す', async () => {
    const user = (loginId: string, id: string): MeOutput => ({
      user: { id, loginId, displayName: loginId },
      tenant: { code: 'alpha', name: 'テナント甲' },
      permissions: [],
    });
    const next = user('jiro', '00000000-0000-4000-8000-000000000002');
    const client = filled();
    client.setQueryData(meQuery.queryKey, user('taro', '00000000-0000-4000-8000-000000000001'));
    stubApi({ 'GET /api/me': () => Response.json(next) });

    await client.query(meQuery);

    expect(kept(client)).toEqual([undefined, 'system']);
    expect(client.getQueryData(meQuery.queryKey)).toEqual(next);
  });

  // ログアウトと 401 は、どちらもこの移動を通る
  it.each<[Side, unknown[]]>([
    ['system', ['tenant', undefined]],
    ['tenant', [undefined, 'system']],
  ])('%s のログインに移るときは、その側だけを消す', async (side, expected) => {
    const client = filled();

    await leaveToLogin(() => undefined, client, side);

    expect(kept(client)).toEqual(expected);
  });
});
