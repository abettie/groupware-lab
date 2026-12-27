import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderPage } from '../test/render.tsx';
import { PermissionsProvider, RequirePermission, useCan } from './permissions.tsx';

const page = (
  <RequirePermission permission="user.manage">
    <p>管理の本文</p>
  </RequirePermission>
);

describe('RequirePermission', () => {
  it('権限があれば、中を表示する', () => {
    renderPage([
      {
        path: '/',
        element: <PermissionsProvider permissions={['user.manage']}>{page}</PermissionsProvider>,
      },
    ]);

    expect(screen.getByText('管理の本文')).toBeDefined();
    expect(screen.queryByText('この画面を使う権限がありません')).toBeNull();
  });

  it('権限がなければ、ホームへの link を出す', () => {
    renderPage([
      {
        path: '/',
        element: <PermissionsProvider permissions={['audit.read']}>{page}</PermissionsProvider>,
      },
    ]);

    expect(screen.queryByText('管理の本文')).toBeNull();
    expect(screen.getByText('この画面を使う権限がありません')).toBeDefined();
    expect(screen.getByRole('link', { name: 'ホームへ' }).getAttribute('href')).toBe('/');
  });

  it('Provider がなければ、使えない', () => {
    function Probe() {
      return <p>{String(useCan()('schedule.use'))}</p>;
    }
    renderPage([{ path: '/', element: <Probe /> }]);

    expect(screen.getByText('false')).toBeDefined();
  });
});
