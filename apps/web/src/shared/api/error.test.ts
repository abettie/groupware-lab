import { errorMessages } from '@groupware-lab/contract/common/error';
import { describe, expect, it } from 'vitest';
import { ApiError, describeError, toApiError } from './error.ts';

describe('toApiError', () => {
  it('定義どおりの body を読む', async () => {
    const body = {
      error: {
        code: 'invalid_request',
        requestId: 'r1',
        fields: [{ path: 'a', code: 'required' }],
      },
    };
    const error = await toApiError(Response.json(body, { status: 400 }));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 400, code: 'invalid_request', requestId: 'r1' });
    expect(error.fields).toEqual([{ path: 'a', code: 'required' }]);
  });

  it.each([
    [502, '<html></html>', 'unavailable'],
    [500, '', 'internal_error'],
    [400, '{"message":"x"}', 'internal_error'],
  ])('定義と違う %i の body も ApiError にする', async (status, body, code) => {
    const error = await toApiError(new Response(body, { status }));

    expect(error).toMatchObject({ status, code, requestId: null });
  });

  it('Retry-After を読む', async () => {
    const res = new Response('', { status: 429, headers: { 'Retry-After': '90' } });

    expect((await toApiError(res)).retryAfterSeconds).toBe(90);
  });
});

describe('describeError', () => {
  it('通信の失敗', () => {
    expect(describeError(new TypeError('secret'))).toEqual({
      message: '通信できませんでした。接続を確認してください',
      requestId: null,
      canRetry: true,
    });
  });

  it('ほかの例外の message は出さない', () => {
    expect(describeError(new Error('secret')).message).toBe(errorMessages.internal_error);
  });

  it('待つ時間を含める', () => {
    const error = new ApiError({ status: 429, code: 'rate_limited', retryAfterSeconds: 90 });

    expect(describeError(error).message).toContain('約 2 分後');
  });

  it('4xx は再試行できないとする', () => {
    const error = new ApiError({ status: 403, code: 'forbidden', requestId: 'r' });

    expect(describeError(error)).toEqual({
      message: errorMessages.forbidden,
      requestId: 'r',
      canRetry: false,
    });
  });
});
