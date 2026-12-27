import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureDefinition } from '../shared/layout/types.ts';
import { renderPage } from '../shared/test/render.tsx';
import { layoutRoutes } from './routes.tsx';

const features: FeatureDefinition[] = [
  {
    routes: [{ path: '/posts', element: <p>掲示板の本文</p> }],
    menu: [{ section: 'sharing', label: '掲示板', to: '/posts', permission: null }],
  },
  {
    layout: 'system',
    routes: [{ path: '/system/tenants', element: <p>テナントの本文</p> }],
    menu: [{ section: 'system', label: 'テナント', to: '/system/tenants', permission: null }],
  },
  {
    layout: 'public',
    routes: [{ path: '/login', element: <p>ログインの本文</p> }],
    menu: [],
  },
];

beforeEach(() => {
  vi.stubGlobal('fetch', (url: string) =>
    Promise.resolve(
      Response.json(
        url === '/api/system/me'
          ? { loginId: 'operator' }
          : {
              user: {
                id: '00000000-0000-4000-8000-000000000001',
                loginId: 'taro',
                displayName: '太郎',
              },
              tenant: { code: 'alpha', name: 'テナント甲' },
              permissions: [],
            },
      ),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const show = (path: string, list = features) =>
  renderPage(layoutRoutes(list, <p>ホームの本文</p>), { path });

const links = () =>
  within(screen.getByRole('navigation'))
    .getAllByRole('link')
    .map((link) => link.textContent);

describe('layoutRoutes', () => {
  it('tenant の枠には tenant の menu だけを出す', async () => {
    show('/posts');

    expect(await screen.findByText('掲示板の本文')).toBeDefined();
    expect(links()).toEqual(['掲示板']);
  });

  it('system の枠には system の menu だけを出す', async () => {
    show('/system/tenants');

    expect(await screen.findByText('テナントの本文')).toBeDefined();
    expect(links()).toEqual(['テナント']);
    expect(screen.getByText('システム管理', { selector: 'p, div' })).toBeDefined();
  });

  it('public の枠には header と menu がない', async () => {
    show('/login');

    expect(await screen.findByText('ログインの本文')).toBeDefined();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('banner')).toBeNull();
  });

  it('ない画面は tenant の枠で表示する', async () => {
    show('/system/nothing');

    expect(await screen.findByRole('heading', { name: 'ページが見つかりません' })).toBeDefined();
    expect(links()).toEqual(['掲示板']);
  });

  it('機能がなくても動く', async () => {
    show('/', []);

    expect(await screen.findByText('ホームの本文')).toBeDefined();
  });
});
