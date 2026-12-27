import type { Permission } from '@groupware-lab/contract/common/permission';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureDefinition } from '../shared/layout/types.ts';
import { renderPage } from '../shared/test/render.tsx';
import { layoutRoutes } from './routes.tsx';

const features: FeatureDefinition[] = [
  {
    routes: [],
    menu: [
      { section: 'sharing', label: '掲示板', to: '/posts', permission: null },
      { section: 'admin', label: 'ユーザー', to: '/users', permission: 'user.manage' },
      { section: 'admin', label: '監査ログ', to: '/audit', permission: 'audit.read' },
    ],
  },
];

let permissions: Permission[];

beforeEach(() => {
  permissions = [];
  vi.stubGlobal('fetch', () =>
    Promise.resolve(
      Response.json({
        user: { id: '00000000-0000-4000-8000-000000000001', loginId: 'taro', displayName: '太郎' },
        tenant: { code: 'alpha', name: 'テナント甲' },
        permissions,
      }),
    ),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

async function show() {
  const rendered = renderPage(layoutRoutes(features, <p>ホームの本文</p>));
  await screen.findByText('ホームの本文');
  return rendered;
}

const nav = () => within(screen.getByRole('navigation'));
const links = () =>
  nav()
    .getAllByRole('link')
    .map((link) => link.textContent);
const headings = () =>
  nav()
    .getAllByRole('heading')
    .map((heading) => heading.textContent);

describe('TenantLayout のメニュー', () => {
  it.each<[Permission[], string[], string[]]>([
    [[], ['掲示板'], ['情報共有']],
    [['user.manage'], ['掲示板', 'ユーザー'], ['情報共有', '管理']],
    [['audit.read'], ['掲示板', '監査ログ'], ['情報共有', '管理']],
    [
      ['user.manage', 'audit.read'],
      ['掲示板', 'ユーザー', '監査ログ'],
      ['情報共有', '管理'],
    ],
  ])('権限 %j', async (held, expectedLinks, expectedHeadings) => {
    permissions = held;

    await show();

    expect(links()).toEqual(expectedLinks);
    expect(headings()).toEqual(expectedHeadings);
  });

  it('読み直して権限が変わると、表示も変わる', async () => {
    const { client } = await show();
    expect(links()).toEqual(['掲示板']);

    permissions = ['user.manage'];
    await client.invalidateQueries();

    await waitFor(() => {
      expect(links()).toEqual(['掲示板', 'ユーザー']);
    });
  });
});
