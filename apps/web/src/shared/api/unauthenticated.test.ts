import { afterEach, describe, expect, it, vi } from 'vitest';
import { toApiError } from './error.ts';
import { onUnauthenticated } from './unauthenticated.ts';

const listener = vi.fn();
const stop = onUnauthenticated(listener);

afterEach(() => {
  listener.mockClear();
});

const response = (status: number, code: string) =>
  Response.json({ error: { code, requestId: 'r1' } }, { status });

describe('onUnauthenticated', () => {
  it('401 unauthenticated を知らせる', async () => {
    await toApiError(response(401, 'unauthenticated'));

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'invalid_credentials'],
    [403, 'forbidden'],
    [500, 'internal_error'],
  ])('%i %s では知らせない', async (status, code) => {
    await toApiError(response(status, code));

    expect(listener).not.toHaveBeenCalled();
  });

  it('解除した後は知らせない', async () => {
    stop();
    await toApiError(response(401, 'unauthenticated'));

    expect(listener).not.toHaveBeenCalled();
  });
});
