import { QueryClient } from '@tanstack/react-query';
import { ApiError, isNetworkError } from './error.ts';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (failureCount, error) =>
          failureCount < 2 &&
          (isNetworkError(error) || (error instanceof ApiError && error.status >= 500)),
      },
      // offline で保留にすると送信中のまま戻らないため、すぐに失敗させる
      mutations: { retry: false, networkMode: 'always' },
    },
  });
}

/** テナントの画面と、システム管理の画面。同じブラウザーで、両方にログインできる */
export type Side = 'tenant' | 'system';

/** システム管理の query の key は、これで始める。ほかはテナントの側とする */
export const SYSTEM_KEY = 'system';

export const isSideKey = (queryKey: readonly unknown[], side: Side): boolean =>
  (queryKey[0] === SYSTEM_KEY) === (side === 'system');

/** 片方の側の cache を消す。もう片方は残す */
export function clearCache(client: QueryClient, side: Side): void {
  client.removeQueries({ predicate: (query) => isSideKey(query.queryKey, side) });
  client.getMutationCache().clear();
}
