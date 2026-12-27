import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderPage } from '../test/render.tsx';
import type { Viewport } from '../test/viewport.ts';
import { AppLayout } from './app-layout.tsx';
import { NotFoundPage, RouteErrorPage } from './error-pages.tsx';
import type { MenuItem } from './types.ts';

const menu: MenuItem[] = [
  { section: 'sharing', label: '掲示板', to: '/posts', permission: null },
  { section: 'schedule', label: '予定', to: '/schedule', permission: null },
  { section: 'me', label: 'ホーム', to: '/', permission: null },
];

function Broken(): never {
  throw new Error('secret');
}

function show(viewport: Viewport, path = '/posts/1') {
  return renderPage(
    [
      {
        element: <AppLayout tenantName="テナント甲" menu={menu} />,
        children: [
          { path: '/', element: <p>ホームの本文</p> },
          { path: '/schedule', element: <p>予定の本文</p> },
          { path: '/posts/1', element: <p>投稿の本文</p> },
          { path: '/broken', element: <Broken />, errorElement: <RouteErrorPage /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
    { viewport, path },
  );
}

const current = () =>
  screen
    .getAllByRole('link')
    .filter((link) => link.getAttribute('aria-current') === 'page')
    .map((link) => link.textContent);

describe('AppLayout', () => {
  it('PC はメニューを常に表示し、分類の順に並べ、現在地を示す', () => {
    show('desktop');
    const nav = screen.getByRole('navigation', { name: 'メニュー' });

    expect(
      within(nav)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['予定・設備', '情報共有', '自分']);
    expect(current()).toEqual(['掲示板']);
    expect(screen.queryByRole('button', { name: 'メニューを開く' })).toBeNull();
    expect(screen.getByText('テナント甲')).toBeDefined();
  });

  it('移動したら本文に focus する', async () => {
    const { user } = show('desktop');
    expect(document.activeElement).toBe(document.body);

    await user.click(screen.getByRole('link', { name: '予定' }));

    expect(document.activeElement).toBe(screen.getByRole('main'));
    expect(current()).toEqual(['予定']);
  });

  it('本文へ移動する link がある', async () => {
    const { user, router } = show('desktop');

    await user.click(screen.getByRole('link', { name: '本文へ移動' }));

    expect(document.activeElement).toBe(screen.getByRole('main'));
    expect(router.state.location.hash).toBe('');
  });

  it('スマートフォンはボタンで開き、Escape で閉じる', async () => {
    const { user } = show('mobile');
    expect(screen.queryByRole('navigation')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'メニューを開く' }));
    expect(screen.getByRole('navigation', { name: 'メニュー' })).toBeDefined();

    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('navigation')).toBeNull();
    });
  });

  it('スマートフォンは移動すると閉じ、本文に focus する', async () => {
    const { user } = show('mobile');
    await user.click(screen.getByRole('button', { name: 'メニューを開く' }));

    await user.click(screen.getByRole('link', { name: '予定' }));

    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getByText('予定の本文')).toBeDefined();
    // drawer が focus を戻す時間を待っても、本文のままであること
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('system は見出しを変える', () => {
    renderPage([{ path: '/', element: <AppLayout tenantName="x" menu={[]} variant="system" /> }]);

    expect(screen.getByText('システム管理')).toBeDefined();
  });

  it('ない画面は、見つからないと表示する', () => {
    show('desktop', '/nothing');

    expect(screen.getByRole('heading', { name: 'ページが見つかりません' })).toBeDefined();
    expect(document.title).toBe('ページが見つかりません | groupware-lab');
  });

  it('画面の失敗は、例外の内容を出さない', () => {
    // 捕まえた例外は console に出るため、ここだけ受け取って確認する
    const error = vi.mocked(console.error).mockImplementation(() => undefined);
    const warn = vi.mocked(console.warn).mockImplementation(() => undefined);
    const { container } = show('desktop', '/broken');

    expect(screen.getByRole('heading', { name: 'エラーが発生しました' })).toBeDefined();
    expect(container.textContent).not.toContain('secret');
    error.mockClear();
    warn.mockClear();
  });
});
