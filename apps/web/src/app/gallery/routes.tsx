import { Anchor, Text, TextInput } from '@mantine/core';
import { Link, type RouteObject } from 'react-router';
import { AppLayout } from '../../shared/layout/app-layout.tsx';
import { NotFoundPage } from '../../shared/layout/error-pages.tsx';
import { PublicLayout } from '../../shared/layout/public-layout.tsx';
import { rootRoute } from '../../shared/layout/root-route.tsx';
import type { MenuItem } from '../../shared/layout/types.ts';
import { Page } from '../../shared/ui/index.ts';

const menu: MenuItem[] = [
  { section: 'schedule', label: '一覧', to: '/', permission: null },
  { section: 'schedule', label: '日時', to: '/datetime', permission: null },
  { section: 'communication', label: '詳細', to: '/detail', permission: null },
  { section: 'sharing', label: '入力', to: '/form', permission: null },
  { section: 'sharing', label: 'dialog', to: '/dialog', permission: null },
  { section: 'sharing', label: '添付', to: '/attachments', permission: null },
  { section: 'system', label: 'システム管理の枠', to: '/system', permission: null },
  { section: 'me', label: 'ログインの前の枠', to: '/public', permission: null },
];

const tenantName = '架空商事株式会社 とても長い名前のテナント(表示の確認用)';

function SamplePage() {
  return (
    <Page title="システム管理の枠">
      <Text>header の色と見出しが、テナントの画面と変わります。</Text>
    </Page>
  );
}

function PublicPage() {
  return (
    <Page title="ログインの前の枠">
      <TextInput label="メールアドレス" />
      <Anchor component={Link} to="/">
        見本の一覧へ戻る
      </Anchor>
    </Page>
  );
}

export const routes: RouteObject[] = [
  rootRoute([
    {
      element: <AppLayout tenantName={tenantName} menu={menu} />,
      children: [
        {
          index: true,
          lazy: async () => ({ Component: (await import('./list-page.tsx')).ListPage }),
        },
        {
          path: 'datetime',
          lazy: async () => ({ Component: (await import('./date-time-page.tsx')).DateTimePage }),
        },
        {
          path: 'detail',
          lazy: async () => ({ Component: (await import('./detail-page.tsx')).DetailPage }),
        },
        {
          path: 'form',
          lazy: async () => ({ Component: (await import('./form-page.tsx')).FormPage }),
        },
        {
          path: 'dialog',
          lazy: async () => ({ Component: (await import('./dialog-page.tsx')).DialogPage }),
        },
        {
          path: 'attachments',
          lazy: async () => ({
            Component: (await import('./attachments-page.tsx')).AttachmentsPage,
          }),
        },
        { path: '*', element: <NotFoundPage /> },
      ],
    },
    {
      element: <AppLayout tenantName={tenantName} menu={menu} variant="system" />,
      children: [{ path: 'system', element: <SamplePage /> }],
    },
    { element: <PublicLayout />, children: [{ path: 'public', element: <PublicPage /> }] },
  ]),
];
