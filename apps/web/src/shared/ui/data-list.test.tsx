import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { renderPage } from '../test/render.tsx';
import type { Viewport } from '../test/viewport.ts';
import { DataList, type DataListProps } from './data-list.tsx';

const props: DataListProps<{ id: string; name: string; place: string }> = {
  label: '予定の一覧',
  items: [{ id: '1', name: '定例', place: '会議室 A' }],
  getKey: (item) => item.id,
  title: { header: '件名', cell: (item) => item.name },
  columns: [{ key: 'place', header: '場所', cell: (item) => item.place }],
  rowActions: (item) => <button type="button">{item.name}を開く</button>,
};

function show(viewport: Viewport, more?: DataListProps<never>['more']) {
  return renderPage(<DataList {...props} {...(more && { more })} />, { viewport });
}

describe('DataList', () => {
  it('PC では表にする', () => {
    show('desktop');
    const table = screen.getByRole('table', { name: '予定の一覧' });

    expect(within(table).getByRole('columnheader', { name: '場所' })).toBeDefined();
    expect(within(table).getByRole('rowheader', { name: '定例' })).toBeDefined();
    expect(within(table).getByRole('button', { name: '定例を開く' })).toBeDefined();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('スマートフォンではカードにする', () => {
    show('mobile');
    const card = within(screen.getByRole('list', { name: '予定の一覧' })).getByRole('listitem');

    expect(screen.queryByRole('table')).toBeNull();
    expect(card.textContent).toContain('定例場所会議室 A');
    expect(within(card).getByRole('button', { name: '定例を開く' })).toBeDefined();
  });

  it('続きがあれば読み込める', async () => {
    const fetchNextPage = vi.fn();
    const { user } = show('desktop', {
      hasNextPage: true,
      isFetchingNextPage: false,
      isFetchNextPageError: false,
      fetchNextPage,
    });

    await user.click(screen.getByRole('button', { name: 'もっと見る' }));

    expect(fetchNextPage).toHaveBeenCalledOnce();
  });

  it('続きの失敗は再試行できる', async () => {
    const fetchNextPage = vi.fn();
    const { user } = show('mobile', {
      hasNextPage: true,
      isFetchingNextPage: false,
      isFetchNextPageError: true,
      fetchNextPage,
    });

    await user.click(screen.getByRole('button', { name: '再試行' }));

    expect(fetchNextPage).toHaveBeenCalledOnce();
  });
});
