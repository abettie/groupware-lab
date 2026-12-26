import { describe, expect, it } from 'vitest';
import { ApiError } from './error.ts';
import { createQueryClient } from './query-client.ts';

describe('createQueryClient', () => {
  const { queries, mutations } = createQueryClient().getDefaultOptions();
  const retry = queries?.retry;
  if (typeof retry !== 'function') throw new Error('retry が関数ではありません');

  it.each([
    ['4xx', new ApiError({ status: 404, code: 'not_found' }), false],
    ['429', new ApiError({ status: 429, code: 'rate_limited' }), false],
    ['5xx', new ApiError({ status: 503, code: 'unavailable' }), true],
    ['通信の失敗', new TypeError('x'), true],
    ['応答の形式の誤り', new Error('x'), false],
  ])('%s の再試行', (_name, error, expected) => {
    expect(retry(0, error)).toBe(expected);
    expect(retry(2, error)).toBe(false);
  });

  it('mutation は再試行しない', () => {
    expect(mutations?.retry).toBe(false);
  });
});
