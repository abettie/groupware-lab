import type { MeOutput } from '@groupware-lab/contract/auth';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app.tsx';
import { setViewport } from '../shared/test/viewport.ts';

const token = 'a'.repeat(43);
const otherToken = 'b'.repeat(43);
const linkPath = `/password/set#tenant=alpha&token=${token}`;
const newPassword = 'my brand new passphrase';

const me: MeOutput = {
  user: { id: '00000000-0000-4000-8000-000000000001', loginId: 'taro', displayName: '太郎' },
  tenant: { code: 'alpha', name: 'テナント甲' },
  permissions: [],
};

const apiError = (code: string) =>
  Response.json({ error: { code, requestId: 'req-1' } }, { status: 409 });

/** API を差し替えて、送った本文を読めるようにする */
function stubApi(overrides: Record<string, () => Response> = {}) {
  const handlers: Record<string, () => Response> = {
    'GET /api/me': () => Response.json(me),
    'POST /api/auth/password/forgot': () => Response.json({}, { status: 202 }),
    'POST /api/auth/password/set': () => new Response(null, { status: 204 }),
    'POST /api/me/password': () => new Response(null, { status: 204 }),
    ...overrides,
  };
  const bodies: unknown[] = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const handler = handlers[`${init?.method ?? 'GET'} ${url}`];
    if (!handler) throw new Error(`想定しない request: ${url}`);
    if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body));
    return Promise.resolve(handler());
  });
  return { bodies };
}

function show(path: string) {
  window.history.replaceState(null, '', path);
  render(<App />);
  return userEvent.setup();
}

const currentUrl = () => `${window.location.pathname}${window.location.hash}`;
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}( \\*)?$`));
const button = (name: string) => screen.findByRole('button', { name });

beforeEach(() => {
  setViewport('desktop');
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('再設定の申請', () => {
  it('送った後は、該当者の有無を示さない案内にする', async () => {
    window.localStorage.setItem('groupware-lab:tenant-code', 'alpha');
    const { bodies } = stubApi();
    const user = show('/password/forgot');
    await button('メールを送る');

    await user.type(field('ログイン ID'), 'Taro');
    await user.click(await button('メールを送る'));

    expect((await screen.findByRole('status')).textContent).toContain('登録があれば');
    expect(screen.queryByRole('button', { name: 'メールを送る' })).toBeNull();
    expect(bodies).toEqual([{ tenantCode: 'alpha', loginId: 'taro' }]);
  });

  it('ログイン画面から移れる', async () => {
    stubApi();
    const user = show('/login');

    await user.click(await screen.findByRole('link', { name: 'パスワードを忘れた場合' }));

    expect(await button('メールを送る')).toBeDefined();
  });
});

describe('パスワードの設定', () => {
  it('リンクの値を URL と履歴から消し、設定するとログイン画面に移る', async () => {
    const { bodies } = stubApi();
    const user = show(linkPath);
    await button('パスワードを設定');
    await waitFor(() => {
      expect(currentUrl()).toBe('/password/set');
    });
    expect(JSON.stringify(window.history.state)).not.toContain(token);
    expect(JSON.stringify(window.localStorage)).not.toContain(token);

    await user.type(field('新しいパスワード'), newPassword);
    await user.click(await button('パスワードを設定'));

    await waitFor(() => {
      expect(currentUrl()).toBe('/login/alpha');
    });
    expect(await screen.findByText(/パスワードを設定しました/)).toBeDefined();
    expect(bodies).toEqual([{ tenantCode: 'alpha', token, newPassword }]);
  });

  it('使えないリンクは、理由を分けない文を出す', async () => {
    stubApi({ 'POST /api/auth/password/set': () => apiError('password_link_invalid') });
    const user = show(linkPath);
    await button('パスワードを設定');

    await user.type(field('新しいパスワード'), newPassword);
    await user.click(await button('パスワードを設定'));

    expect(await screen.findByText(/このリンクは使えません/)).toBeDefined();
  });

  it('短いパスワードは送らない', async () => {
    const { bodies } = stubApi();
    const user = show(linkPath);
    await button('パスワードを設定');

    await user.type(field('新しいパスワード'), 'short');
    await user.click(await button('パスワードを設定'));

    expect(await screen.findByText('15 文字以上で入力してください')).toBeDefined();
    expect(bodies).toEqual([]);
  });

  it('同じ tab で別のリンクを開くと、新しい値を使う', async () => {
    const { bodies } = stubApi();
    const user = show(linkPath);
    await button('パスワードを設定');
    await waitFor(() => {
      expect(currentUrl()).toBe('/password/set');
    });

    // router が履歴に持つ番号を付ける(app.test.tsx の visit と同じ)
    act(() => {
      const { idx } = window.history.state as { idx: number };
      const url = `/password/set#tenant=alpha&token=${otherToken}`;
      window.history.pushState({ idx: idx + 1, key: 'visit', usr: null }, '', url);
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => {
      expect(currentUrl()).toBe('/password/set');
    });
    await user.type(field('新しいパスワード'), newPassword);
    await user.click(await button('パスワードを設定'));

    await waitFor(() => {
      expect(bodies).toEqual([{ tenantCode: 'alpha', token: otherToken, newPassword }]);
    });
  });

  it.each(['/password/set', '/password/set#tenant=alpha&token=short'])(
    '%s は案内を出す',
    async (path) => {
      stubApi();
      show(path);

      expect(await screen.findByText(/もう一度申請してください/)).toBeDefined();
      expect(screen.queryByRole('button', { name: 'パスワードを設定' })).toBeNull();
      expect(screen.getByRole('link', { name: '再設定を申請する' })).toBeDefined();
    },
  );
});

describe('自分の設定', () => {
  const change = async (user: ReturnType<typeof userEvent.setup>) => {
    await button('パスワードを変更');
    await user.type(field('現在のパスワード'), 'current password value');
    await user.type(field('新しいパスワード'), newPassword);
    await user.click(await button('パスワードを変更'));
  };

  it('変更の後は、入力を空にする', async () => {
    const { bodies } = stubApi();
    const user = show('/me');

    await change(user);

    expect(await screen.findByText('パスワードを変更しました')).toBeDefined();
    await waitFor(() => {
      expect((field('現在のパスワード') as HTMLInputElement).value).toBe('');
    });
    expect((field('新しいパスワード') as HTMLInputElement).value).toBe('');
    expect(bodies).toEqual([{ currentPassword: 'current password value', newPassword }]);
    expect(screen.getByRole('link', { name: '自分の設定' })).toBeDefined();
  });

  it('現在のパスワードの誤りを出す', async () => {
    stubApi({ 'POST /api/me/password': () => apiError('current_password_incorrect') });
    const user = show('/me');

    await change(user);

    expect(await screen.findByText('現在のパスワードが違います')).toBeDefined();
  });
});
