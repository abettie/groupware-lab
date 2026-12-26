import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error.ts';
import { renderPage } from '../test/render.tsx';
import { QueryContent, type QueryState } from './query-content.tsx';

function state(overrides: Partial<QueryState<string[]>>): QueryState<string[]> {
  return { data: undefined, error: null, isFetching: false, refetch: vi.fn(), ...overrides };
}

function show(query: QueryState<string[]>) {
  return renderPage(
    <QueryContent
      query={query}
      empty={{ when: (data) => data.length === 0, message: '予定はありません' }}
    >
      {(data) => <p>{data.join()}</p>}
    </QueryContent>,
  );
}

const failure = new ApiError({ status: 503, code: 'unavailable', requestId: 'req-3' });

describe('QueryContent', () => {
  it('読み込み中', () => {
    show(state({}));

    expect(screen.getByRole('status').textContent).toBe('読み込んでいます');
  });

  it('データ', () => {
    show(state({ data: ['a'] }));

    expect(screen.getByText('a')).toBeDefined();
  });

  it('0 件', () => {
    show(state({ data: [] }));

    expect(screen.getByText('予定はありません')).toBeDefined();
  });

  it('失敗は再試行できる', async () => {
    const refetch = vi.fn();
    const { user } = show(state({ error: failure, refetch }));

    expect(screen.getByRole('alert').textContent).toContain('req-3');
    await user.click(screen.getByRole('button', { name: '再試行' }));

    expect(refetch).toHaveBeenCalledOnce();
  });

  it('再試行しても変わらない失敗には、ボタンを出さない', () => {
    show(state({ error: new ApiError({ status: 403, code: 'forbidden' }) }));

    expect(screen.queryByRole('button', { name: '再試行' })).toBeNull();
  });

  it.each([[undefined], [['古いデータ']]])('not_found は古いデータも出さない: %s', (data) => {
    show(state({ data, error: new ApiError({ status: 404, code: 'not_found' }) }));

    expect(screen.getByText('見つかりません')).toBeDefined();
    expect(screen.queryByRole('button', { name: '再試行' })).toBeNull();
    expect(screen.queryByText('古いデータ')).toBeNull();
  });

  it('再取得の失敗は、データの上に出す', () => {
    show(state({ data: ['a'], error: failure }));

    expect(screen.getByRole('alert')).toBeDefined();
    expect(screen.getByText('a')).toBeDefined();
  });

  it('続きの読み込みの失敗は出さない', () => {
    show(state({ data: ['a'], error: failure, isFetchNextPageError: true }));

    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('QueryContent の権限の失効', () => {
  it.each([
    [401, 'unauthenticated', 'ログインしてください'],
    [403, 'forbidden', 'この操作を行う権限がありません'],
  ])('%i は古いデータを出さず、エラーだけを出す', (status, code, message) => {
    show(state({ data: ['古いデータ'], error: new ApiError({ status, code }) }));

    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(screen.queryByText('古いデータ')).toBeNull();
  });
});
