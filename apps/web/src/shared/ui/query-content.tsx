import { Stack } from '@mantine/core';
import type { ReactNode } from 'react';
import { ApiError, describeError } from '../api/error.ts';
import { EmptyState } from './empty-state.tsx';
import { ErrorNotice } from './error-notice.tsx';
import { Loading } from './loading.tsx';

/** useQuery と useInfiniteQuery の結果を渡せる形 */
export interface QueryState<T> {
  data: T | undefined;
  error: Error | null;
  isFetching: boolean;
  refetch: () => unknown;
  isFetchNextPageError?: boolean;
}

export interface QueryContentProps<T> {
  query: QueryState<T>;
  empty?: { when: (data: T) => boolean; message: string; action?: ReactNode };
  loading?: 'list' | 'detail';
  errorMessages?: Readonly<Record<string, string>>;
  children: (data: T) => ReactNode;
}

export function QueryContent<T>({
  query,
  empty,
  loading = 'list',
  errorMessages,
  children,
}: QueryContentProps<T>) {
  const { data, error, isFetching, refetch, isFetchNextPageError } = query;

  // 削除や権限の変更の後は、古いデータも表示しない
  if (error instanceof ApiError && error.code === 'not_found') {
    return <EmptyState message="見つかりません" />;
  }

  // 権限がなくなった後は、続きの読み込みで分かった場合も、古いデータを出さない
  const revoked =
    error instanceof ApiError && ['unauthenticated', 'forbidden'].includes(error.code);
  let notice: ReactNode = null;
  // 続きの読み込みの失敗は、「もっと見る」の場所に出る
  if (error && (revoked || !isFetchNextPageError)) {
    const { canRetry } = describeError(error);
    notice = (
      <ErrorNotice
        error={error}
        {...(errorMessages && { errorMessages })}
        retrying={isFetching}
        {...(canRetry && { onRetry: () => void refetch() })}
      />
    );
  }
  if (revoked) return notice;

  if (data === undefined) return notice ?? <Loading variant={loading} />;

  return (
    <Stack>
      {notice}
      {empty?.when(data) ? (
        <EmptyState message={empty.message} action={empty.action} />
      ) : (
        children(data)
      )}
    </Stack>
  );
}
