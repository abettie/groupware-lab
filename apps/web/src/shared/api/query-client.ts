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
