import type { MeOutput } from '@groupware-lab/contract/auth';
import { notifications } from '@mantine/notifications';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app.tsx';
import { setViewport } from './shared/test/viewport.ts';

const storageKey = 'groupware-lab:tenant-code';

const me = (
  displayName = '山田 太郎',
  id = '00000000-0000-4000-8000-000000000001',
  tenantCode = 'alpha',
): MeOutput => ({
  user: { id, loginId: 'taro', displayName },
  tenant: { code: tenantCode, name: '株式会社アルファ' },
  permissions: [],
});

const apiError = (status: number, code: string, headers?: HeadersInit) =>
  Response.json({ error: { code, requestId: 'req-1' } }, { status, ...(headers && { headers }) });

type Handler = (body: unknown, init: RequestInit | undefined) => Response | Promise<Response>;

/** API を差し替える。既定はログイン中で、どれも成功する */
function stubApi(overrides: Record<string, Handler> = {}) {
  const handlers: Record<string, Handler> = {
    'GET /api/me': () => Response.json(me()),
    'GET /api/health': () => Response.json({ status: 'ok' }),
    'POST /api/auth/login': () => new Response(null, { status: 204 }),
    'POST /api/auth/logout': () => new Response(null, { status: 204 }),
    ...overrides,
  };
  const fetchStub = vi.fn((url: string, init?: RequestInit) => {
    const handler = handlers[`${init?.method ?? 'GET'} ${url}`];
    if (!handler) throw new Error(`想定しない request: ${url}`);
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    return Promise.resolve(handler(body, init));
  });
  vi.stubGlobal('fetch', fetchStub);
  const calls = (key: string) =>
    fetchStub.mock.calls.filter(([url, init]) => `${init?.method ?? 'GET'} ${url}` === key);
  return { calls };
}

function show(path = '/') {
  window.history.replaceState(null, '', path);
  render(<App />);
  return userEvent.setup();
}

const currentPath = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}( \\*)?$`));

/** 1 回目だけ応答し、以後は next を返す(既定は待たせ続ける) */
function once(first: () => Response, next: Handler = () => new Promise(() => undefined)): Handler {
  let count = 0;
  return (body, init) => {
    count += 1;
    return count === 1 ? first() : next(body, init);
  };
}

const healthOk = () => Response.json({ status: 'ok' });

/** 別の tab から戻ったときの読み直し */
function refocus() {
  act(() => {
    window.dispatchEvent(new Event('visibilitychange'));
  });
}

/** アドレスの変更で、SPA のまま画面を移る。idx は router が履歴に持つ番号 */
function visit(path: string) {
  act(() => {
    const { idx } = window.history.state as { idx: number };
    window.history.pushState({ idx: idx + 1, key: 'visit', usr: null }, '', path);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

async function showNotification() {
  act(() => {
    // 時間で消えると、消す処理がなくても通ってしまう
    notifications.show({ message: '前の人の通知', autoClose: false });
  });
  expect(await screen.findByText('前の人の通知')).toBeDefined();
}

async function expectNoNotification() {
  await waitFor(() => {
    expect(screen.queryByText('前の人の通知')).toBeNull();
  });
}

type User = ReturnType<typeof userEvent.setup>;

async function fill(user: User, { tenantCode }: { tenantCode?: string } = {}) {
  await screen.findByRole('button', { name: 'ログイン' });
  if (tenantCode) await user.type(field('テナントコード'), tenantCode);
  await user.type(field('ログイン ID'), 'Taro');
  await user.type(field('パスワード'), 'correct horse battery');
  await user.click(screen.getByRole('button', { name: 'ログイン' }));
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('テナントの枠', () => {
  it('me を読むまで、中の画面を描画しない', () => {
    const { calls } = stubApi({ 'GET /api/me': () => new Promise<Response>(() => undefined) });
    show();

    expect(screen.getByRole('status').textContent).toBe('読み込んでいます');
    expect(screen.queryByRole('heading', { name: 'ホーム' })).toBeNull();
    expect(calls('GET /api/health')).toHaveLength(0);
  });

  it('テナント名と氏名を出し、中の画面を表示する', async () => {
    stubApi();
    show();

    expect(await screen.findByText('API に接続しました')).toBeDefined();
    expect(screen.getByText('株式会社アルファ')).toBeDefined();
    expect(screen.getByRole('button', { name: '山田 太郎' })).toBeDefined();
  });

  it('幅の狭い画面では、氏名の 1 文字目のボタンにする', async () => {
    setViewport('mobile');
    stubApi();
    show();

    const button = await screen.findByRole('button', { name: '自分のメニュー（山田 太郎）' });
    expect(button.textContent).toBe('山');
  });

  it('me の失敗は、再試行できる', async () => {
    let failing = true;
    stubApi({
      'GET /api/me': () => (failing ? apiError(403, 'forbidden') : Response.json(me())),
    });
    const user = show();
    expect(await screen.findByRole('alert')).toBeDefined();
    expect(screen.queryByRole('heading', { name: 'ホーム' })).toBeNull();

    failing = false;
    await user.click(screen.getByRole('button', { name: '再試行' }));

    expect(await screen.findByRole('heading', { name: 'ホーム' })).toBeDefined();
  });

  it.each([
    ['利用者', me('佐藤 花子', '00000000-0000-4000-8000-000000000002')],
    ['テナント(user の ID は同じ)', me('佐藤 花子', undefined, 'beta')],
  ])(
    '読み直して%sが替わっていたら、枠を作り直し、前の cache と通知を残さない',
    async (_name, next) => {
      let current = me();
      stubApi({ 'GET /api/me': () => Response.json(current), 'GET /api/health': once(healthOk) });
      show();
      await screen.findByText('API に接続しました');
      await showNotification();
      const header = screen.getByRole('banner');

      current = next;
      refocus();

      expect(await screen.findByRole('button', { name: '佐藤 花子' })).toBeDefined();
      expect(await screen.findByText('確認しています')).toBeDefined();
      expect(screen.queryByText('API に接続しました')).toBeNull();
      expect(screen.getByRole('banner')).not.toBe(header);
      await expectNoNotification();
    },
  );

  it('ログイン中にログイン画面でログインし直すと、前の人の cache を使わない', async () => {
    stubApi({ 'GET /api/me': once(() => Response.json(me())) });
    const user = show();
    await screen.findByText('API に接続しました');

    visit('/login');
    await fill(user, { tenantCode: 'alpha' });

    expect(await screen.findByText('読み込んでいます')).toBeDefined();
    expect(screen.queryByRole('button', { name: '山田 太郎' })).toBeNull();
  });
});

describe('401', () => {
  it('未ログインならログイン画面に移り、ログインの後に元の画面へ戻る', async () => {
    let signedIn = false;
    const { calls } = stubApi({
      'GET /api/me': () => (signedIn ? Response.json(me()) : apiError(401, 'unauthenticated')),
      'POST /api/auth/login': () => {
        signedIn = true;
        return new Response(null, { status: 204 });
      },
    });
    const user = show('/?tab=a#b');

    await fill(user, { tenantCode: 'Alpha' });

    expect(await screen.findByRole('heading', { name: 'ホーム' })).toBeDefined();
    expect(currentPath()).toBe('/?tab=a#b');
    expect(window.localStorage.getItem(storageKey)).toBe('alpha');
    const [, init] = calls('POST /api/auth/login')[0] ?? [];
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(init?.body as string)).toEqual({
      tenantCode: 'alpha',
      loginId: 'taro',
      password: 'correct horse battery',
    });
    expect(Object.values(window.localStorage)).not.toContain('taro');
  });

  it('画面の中の API が 401 を返しても移る。戻り先は URL に出さない', async () => {
    let meCalls = 0;
    stubApi({
      'GET /api/me': () => {
        meCalls += 1;
        return Response.json(me());
      },
      'GET /api/health': () => apiError(401, 'unauthenticated'),
    });
    show('/?tab=a');

    expect(await screen.findByRole('heading', { name: 'ログイン' })).toBeDefined();
    expect(currentPath()).toBe('/login');
    expect(window.history.state).toMatchObject({ usr: { from: '/?tab=a' } });
    expect(screen.queryByText('株式会社アルファ')).toBeNull();
    expect(meCalls).toBe(1);
  });

  it('通知と cache を消して移り、ログインし直しても前の結果を出さない', async () => {
    stubApi({
      'GET /api/health': once(
        healthOk,
        once(() => apiError(401, 'unauthenticated')),
      ),
    });
    const user = show();
    await screen.findByText('API に接続しました');
    await showNotification();

    refocus();

    expect(await screen.findByRole('heading', { name: 'ログイン' })).toBeDefined();
    await expectNoNotification();
    await fill(user, { tenantCode: 'alpha' });
    expect(await screen.findByText('確認しています')).toBeDefined();
    expect(screen.queryByText('API に接続しました')).toBeNull();
  });

  it('移った後は、ログインせずに戻っても前の人の表示を出さない', async () => {
    stubApi({
      'GET /api/me': once(() => Response.json(me())),
      'GET /api/health': () => apiError(401, 'unauthenticated'),
    });
    show();
    await screen.findByRole('heading', { name: 'ログイン' });

    visit('/');

    expect(await screen.findByText('読み込んでいます')).toBeDefined();
    expect(screen.queryByRole('button', { name: '山田 太郎' })).toBeNull();
  });

  it('401 が同時に来ても、戻り先を保って移る。後から届いても変えない', async () => {
    let late: (response: Response) => void = () => undefined;
    const unauthenticated = () => apiError(401, 'unauthenticated');
    stubApi({
      'GET /api/me': once(() => Response.json(me()), unauthenticated),
      'GET /api/health': once(
        healthOk,
        once(unauthenticated, () => new Promise<Response>((resolve) => (late = resolve))),
      ),
    });
    show('/?tab=a');
    await screen.findByText('API に接続しました');

    refocus();
    await screen.findByRole('heading', { name: 'ログイン' });

    expect(window.history.state).toMatchObject({ usr: { from: '/?tab=a' } });
    await act(async () => {
      late(unauthenticated());
      await Promise.resolve();
    });
    expect(window.history.state).toMatchObject({ usr: { from: '/?tab=a' } });
  });

  it('ログイン画面の invalid_credentials では移らず、パスワードだけを空にする', async () => {
    stubApi({ 'POST /api/auth/login': () => apiError(401, 'invalid_credentials') });
    const user = show('/login');

    await fill(user, { tenantCode: 'alpha' });

    expect((await screen.findByRole('alert')).textContent).toContain('ログインできませんでした');
    expect(currentPath()).toBe('/login');
    expect(field('テナントコード')).toHaveProperty('value', 'alpha');
    expect(field('ログイン ID')).toHaveProperty('value', 'Taro');
    expect(field('パスワード')).toHaveProperty('value', '');
    expect(window.localStorage.getItem(storageKey)).toBeNull();
  });
});

describe('ログイン画面', () => {
  it('記憶したテナントコードを入れ、自動入力の指定を付ける', async () => {
    window.localStorage.setItem(storageKey, 'beta');
    stubApi();
    show('/login');

    await screen.findByRole('button', { name: 'ログイン' });
    expect(field('テナントコード')).toHaveProperty('value', 'beta');
    expect(field('テナントコード').getAttribute('autocomplete')).toBe('organization');
    expect(field('ログイン ID').getAttribute('autocomplete')).toBe('username');
    expect(field('パスワード').getAttribute('autocomplete')).toBe('current-password');
    for (const label of ['テナントコード', 'ログイン ID', 'パスワード']) {
      expect(field(label).getAttribute('autocapitalize')).toBe('none');
      expect(field(label).getAttribute('spellcheck')).toBe('false');
    }
  });

  it('パスワードの表示を切り替えられる', async () => {
    stubApi();
    const user = show('/login');
    await screen.findByRole('button', { name: 'ログイン' });
    expect(field('パスワード').getAttribute('type')).toBe('password');

    screen.getByRole('button', { name: 'パスワードの表示を切り替える' }).focus();
    await user.keyboard('{Enter}');

    expect(field('パスワード').getAttribute('type')).toBe('text');
  });

  it('URL のコードは文字で示し、別のテナントに戻れる', async () => {
    const { calls } = stubApi();
    const user = show('/login/Alpha');

    expect(await screen.findByText('テナントコード: alpha')).toBeDefined();
    expect(screen.queryByLabelText(/^テナントコード/)).toBeNull();
    await user.click(screen.getByRole('link', { name: '別のテナント' }));

    expect(await screen.findByLabelText(/^テナントコード/)).toHaveProperty('value', '');
    expect(currentPath()).toBe('/login');
    expect(calls('POST /api/auth/login')).toHaveLength(0);
  });

  it('URL のコードでログインできる', async () => {
    const { calls } = stubApi();
    const user = show('/login/alpha');

    await fill(user);

    expect(await screen.findByRole('heading', { name: 'ホーム' })).toBeDefined();
    expect(currentPath()).toBe('/');
    const [, init] = calls('POST /api/auth/login')[0] ?? [];
    expect(JSON.parse(init?.body as string)).toMatchObject({ tenantCode: 'alpha' });
  });

  it('入力が残っていても、確認を出さずに離れる', async () => {
    stubApi();
    const user = show('/login/alpha');
    await screen.findByRole('button', { name: 'ログイン' });
    await user.type(field('ログイン ID'), 'taro');

    await user.click(screen.getByRole('link', { name: '別のテナント' }));

    await waitFor(() => {
      expect(currentPath()).toBe('/login');
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('localStorage が使えなくてもログインできる', async () => {
    const denied = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(denied);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(denied);
    stubApi();
    const user = show('/login');

    await fill(user, { tenantCode: 'alpha' });

    expect(await screen.findByRole('heading', { name: 'ホーム' })).toBeDefined();
  });

  it('429 は待つ時間を表示する', async () => {
    stubApi({
      'POST /api/auth/login': () => apiError(429, 'rate_limited', { 'Retry-After': '120' }),
    });
    const user = show('/login');

    await fill(user, { tenantCode: 'alpha' });

    expect((await screen.findByRole('alert')).textContent).toContain('約 2 分後');
  });
});

describe('ログアウト', () => {
  async function logout(user: User) {
    await user.click(await screen.findByRole('button', { name: '山田 太郎' }));
    expect(await screen.findByText('taro')).toBeDefined();
    await user.click(menuItem());
  }

  // jsdom は layout がないため、popover は隠れた扱いになる
  const menuItem = () => screen.getByRole('menuitem', { name: 'ログアウト', hidden: true });

  it.each([
    ['成功した', () => new Response(null, { status: 204 })],
    ['session がすでにない', () => apiError(401, 'unauthenticated')],
  ])('%s場合は、戻り先なしでログイン画面に移る', async (_name, response) => {
    const { calls } = stubApi({ 'POST /api/auth/logout': response });
    const user = show('/?tab=a');

    await logout(user);

    expect(await screen.findByRole('heading', { name: 'ログイン' })).toBeDefined();
    expect(currentPath()).toBe('/login');
    expect(window.history.state).not.toHaveProperty('usr.from');
    const [, init] = calls('POST /api/auth/logout')[0] ?? [];
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('通知と cache を消して移り、ログインし直しても前の結果を出さない', async () => {
    stubApi({ 'GET /api/health': once(healthOk) });
    const user = show();
    await screen.findByText('API に接続しました');
    await showNotification();

    await logout(user);

    expect(await screen.findByRole('heading', { name: 'ログイン' })).toBeDefined();
    await expectNoNotification();
    await fill(user, { tenantCode: 'alpha' });
    expect(await screen.findByText('確認しています')).toBeDefined();
    expect(screen.queryByText('API に接続しました')).toBeNull();
  });

  it('ログアウトの後は、ログインせずに戻っても前の人の表示を出さない', async () => {
    stubApi({ 'GET /api/me': once(() => Response.json(me())) });
    const user = show();
    await logout(user);
    await screen.findByRole('heading', { name: 'ログイン' });

    visit('/');

    expect(await screen.findByText('読み込んでいます')).toBeDefined();
    expect(screen.queryByRole('button', { name: '山田 太郎' })).toBeNull();
  });

  it('失敗したら知らせて、ログイン中のままにする', async () => {
    stubApi({ 'POST /api/auth/logout': () => apiError(503, 'unavailable') });
    const user = show();

    await logout(user);

    expect(await screen.findByText(/現在ご利用いただけません.*req-1/)).toBeDefined();
    expect(screen.getByRole('heading', { name: 'ホーム' })).toBeDefined();
  });

  it('送信中は、もう一度送れない', async () => {
    const { calls } = stubApi({
      'POST /api/auth/logout': () => new Promise<Response>(() => undefined),
    });
    const user = show();
    await logout(user);

    // 送信中はメニューを開けない
    expect(screen.getByRole('button', { name: '山田 太郎' })).toHaveProperty('disabled', true);
    expect(calls('POST /api/auth/logout')).toHaveLength(1);
  });
});

describe('Home', () => {
  it('応答を待つ間は確認中と表示する', async () => {
    stubApi({ 'GET /api/health': () => new Promise<Response>(() => undefined) });
    show();

    expect(await screen.findByText('確認しています')).toBeDefined();
  });

  it.each([
    ['通信に失敗した', () => Promise.reject(new TypeError('network'))],
    ['エラーの status が返った', () => new Response(null, { status: 500 })],
    ['定義と違う応答が返った', () => Response.json({ status: 'ng' })],
  ])('%s場合は接続できないと表示する', async (_name, response) => {
    stubApi({ 'GET /api/health': response });
    show();

    expect(await screen.findByText('API に接続できません')).toBeDefined();
  });
});
