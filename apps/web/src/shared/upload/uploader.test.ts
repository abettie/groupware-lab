import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error.ts';
import { formatFileSize } from './format-file-size.ts';
import { PartUploadError } from './put-part.ts';
import { createUploader } from './uploader.ts';

const fileId = '00000000-0000-4000-8000-000000000000';

/** 送信を手で進められる XMLHttpRequest */
class FakeRequest {
  static sent: FakeRequest[] = [];
  upload: { onprogress: ((event: { loaded: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  status = 0;
  method = '';
  url = '';
  body = new Blob();
  aborted = false;
  settled = false;
  withCredentials = false;
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  send(body: Blob) {
    this.body = body;
    FakeRequest.sent.push(this);
  }
  abort() {
    this.aborted = true;
    this.settled = true;
    this.onabort?.();
  }
  progress(loaded: number) {
    this.upload.onprogress?.({ loaded });
  }
  respond(status = 200) {
    this.settled = true;
    this.status = status;
    this.onload?.();
  }
}

const waiting = () => FakeRequest.sent.filter((request) => !request.settled);
const partOf = (request: FakeRequest) => Number(new URL(request.url).searchParams.get('part'));

interface Call {
  method: string;
  path: string;
  body: unknown;
}
let calls: Call[] = [];
let respond: (call: Call) => Response | undefined = () => undefined;

const errorResponse = (status: number, code: string) =>
  Response.json({ error: { code, requestId: 'r1' } }, { status });

beforeEach(() => {
  vi.useFakeTimers();
  calls = [];
  respond = () => undefined;
  FakeRequest.sent = [];
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
  let issued = 0;
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => {
    const call: Call = {
      method: init.method ?? 'GET',
      path,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    const custom = respond(call);
    if (custom) return Promise.resolve(custom);
    if (path.endsWith('/parts')) {
      const { partNumbers } = call.body as { partNumbers: number[] };
      issued += 1;
      return Promise.resolve(
        Response.json({
          parts: partNumbers.map((partNumber) => ({
            partNumber,
            url: `https://s3.example/o?part=${String(partNumber)}&issued=${String(issued)}`,
          })),
        }),
      );
    }
    if (path.endsWith('/complete')) {
      return Promise.resolve(Response.json({ id: fileId, name: 'a.txt', size: 1 }));
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const flush = () => vi.advanceTimersByTimeAsync(0);
const deletes = () => calls.filter((call) => call.method === 'DELETE');
const completes = () => calls.filter((call) => call.path.endsWith('/complete'));

function begin({ size = 25, partSize = 10 } = {}) {
  const file = new File(['x'.repeat(size)], 'a.txt');
  const start = vi.fn(() =>
    Promise.resolve({ fileId, partSize, partCount: Math.max(1, Math.ceil(size / partSize)) }),
  );
  const controller = new AbortController();
  const progress: number[] = [];
  const result = createUploader({ start })(file, {
    signal: controller.signal,
    onProgress: (bytes) => progress.push(bytes),
  });
  const outcome = result.then(
    (value) => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error }),
  );
  return { start, controller, progress, result, outcome };
}

describe('createUploader', () => {
  it('part に分けて同時に 3 つまで PUT し、順不同で終わっても完了する', async () => {
    const { start, progress, outcome } = begin({ size: 45 });
    await flush();

    expect(start).toHaveBeenCalledWith({ fileName: 'a.txt', size: 45 });
    expect(waiting().map(partOf)).toEqual([1, 2, 3]);
    // URL は送る直前の分だけを取る
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual({
      method: 'POST',
      path: `/api/uploads/${fileId}/parts`,
      body: { partNumbers: [1] },
    });
    expect(waiting()[0]).toMatchObject({ method: 'PUT', withCredentials: false });

    waiting()[2]?.respond();
    await flush();
    expect(waiting().map(partOf)).toEqual([1, 2, 4]);
    for (let i = 0; i < 3; i += 1) {
      for (const request of waiting().reverse()) request.respond();
      await flush();
    }

    expect((await outcome).value).toEqual({ id: fileId, name: 'a.txt', size: 1 });
    expect(FakeRequest.sent.map((request) => request.body.size).sort()).toEqual(
      [10, 10, 10, 10, 5].sort(),
    );
    expect(completes()).toHaveLength(1);
    expect(progress.at(-1)).toBe(45);
    expect(deletes()).toHaveLength(0);
  });

  it('403 なら URL を取り直して送り直し、進み具合を合計し直す', async () => {
    const { progress, outcome } = begin({ size: 20 });
    await flush();
    const [first, second] = waiting();
    first?.progress(8);
    second?.progress(4);
    expect(progress.at(-1)).toBe(12);

    first?.respond(403);
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeRequest.sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    const retried = FakeRequest.sent[2];
    expect(progress.at(-1)).toBe(4);
    expect(retried?.url).not.toBe(first?.url);

    retried?.respond();
    second?.respond();
    await flush();
    expect((await outcome).error).toBeUndefined();
    expect(progress.at(-1)).toBe(20);
  });

  it('再試行は 3 回までで、失敗したら取り消し、ほかの part も中止する', async () => {
    const { outcome } = begin({ size: 20 });
    await flush();
    const other = waiting()[1];
    for (const delay of [1000, 2000, 4000]) {
      waiting()
        .find((request) => partOf(request) === 1)
        ?.respond(500);
      await vi.advanceTimersByTimeAsync(delay);
    }
    waiting()
      .find((request) => partOf(request) === 1)
      ?.respond(500);
    await flush();

    const { error } = await outcome;
    expect(error).toBeInstanceOf(PartUploadError);
    expect((error as Error).message).not.toContain('s3.example');
    expect(FakeRequest.sent.filter((request) => partOf(request) === 1)).toHaveLength(4);
    expect(other?.aborted).toBe(true);
    expect(deletes()).toEqual([
      { method: 'DELETE', path: `/api/uploads/${fileId}`, body: undefined },
    ]);
    expect(completes()).toHaveLength(0);
  });

  it('中止すると、送信を止めて取り消す', async () => {
    const { controller, outcome } = begin();
    await flush();
    controller.abort();
    await flush();

    expect((await outcome).error).toMatchObject({ name: 'AbortError' });
    expect(FakeRequest.sent.every((request) => request.aborted)).toBe(true);
    expect(deletes()).toHaveLength(1);
  });

  it('再試行を待つ間の中止は、すぐに終わる', async () => {
    const { controller, outcome } = begin({ size: 1 });
    await flush();
    waiting()[0]?.respond(500);
    await flush();
    controller.abort();
    await flush();

    expect((await outcome).error).toMatchObject({ name: 'AbortError' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('開始の間に中止したら、開始の後に取り消す', async () => {
    const { controller, outcome } = begin();
    controller.abort();
    await flush();

    expect((await outcome).error).toMatchObject({ name: 'AbortError' });
    expect(FakeRequest.sent).toHaveLength(0);
    expect(deletes()).toHaveLength(1);
  });

  it.each([401, 404])('共通の API の %i は再試行しない', async (status) => {
    respond = (call) =>
      call.path.endsWith('/parts')
        ? errorResponse(status, status === 401 ? 'unauthenticated' : 'not_found')
        : undefined;
    const { outcome } = begin({ size: 1 });
    await flush();

    expect((await outcome).error).toBeInstanceOf(ApiError);
    expect(calls.filter((call) => call.path.endsWith('/parts'))).toHaveLength(1);
  });

  it('complete は 5xx と通信の失敗を再試行する', async () => {
    let failures = 0;
    respond = (call) => {
      if (!call.path.endsWith('/complete') || failures === 2) return undefined;
      failures += 1;
      if (failures === 1) return errorResponse(503, 'unavailable');
      throw new TypeError('network');
    };
    const { outcome } = begin({ size: 1 });
    await flush();
    waiting()[0]?.respond();
    await vi.advanceTimersByTimeAsync(3000);

    expect((await outcome).value).toBeDefined();
    expect(completes()).toHaveLength(3);
    expect(deletes()).toHaveLength(0);
  });

  it('0 byte は 1 part で送る', async () => {
    const { outcome, progress } = begin({ size: 0 });
    await flush();
    expect(FakeRequest.sent.map((request) => request.body.size)).toEqual([0]);
    waiting()[0]?.respond();
    await flush();

    expect((await outcome).value).toBeDefined();
    expect(progress.at(-1)).toBe(0);
  });

  it('start の失敗は、再試行も取り消しもしない', async () => {
    const start = vi.fn(() => Promise.reject(new TypeError('network')));
    const upload = createUploader({ start });
    await expect(
      upload(new File([], 'a'), {
        signal: new AbortController().signal,
        onProgress: () => undefined,
      }),
    ).rejects.toThrow('network');
    expect(start).toHaveBeenCalledTimes(1);
    expect(calls).toHaveLength(0);
  });
});

describe('formatFileSize', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1 KB'],
    [1.5 * 1024 ** 2, '1.5 MB'],
    [1024 ** 2 - 1, '1 MB'],
    [100 * 1024 ** 2, '100 MB'],
    [2 * 1024 ** 3, '2 GB'],
  ])('%i は %s', (bytes, text) => {
    expect(formatFileSize(bytes)).toBe(text);
  });
});
