/** S3 への送信の失敗。URL は秘密のため、error には入れない */
export class PartUploadError extends Error {
  /** 通信できなかったときは 0 */
  readonly status: number;

  constructor(status: number) {
    super(`part upload failed: ${String(status)}`);
    this.name = 'PartUploadError';
    this.status = status;
  }
}

export interface PutPartOptions {
  signal: AbortSignal;
  onProgress: (sentBytes: number) => void;
}

/** 送信の進み具合は fetch では分からないため、XMLHttpRequest を使う */
export function putPart(
  url: string,
  body: Blob,
  { signal, onProgress }: PutPartOptions,
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = new XMLHttpRequest();
    const abort = () => {
      request.abort();
    };
    const settle = (error?: Error) => {
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    request.upload.onprogress = (event) => {
      onProgress(event.loaded);
    };
    request.onload = () => {
      const { status } = request;
      settle(status >= 200 && status < 300 ? undefined : new PartUploadError(status));
    };
    request.onerror = () => {
      settle(new PartUploadError(0));
    };
    request.onabort = () => {
      settle(new DOMException('aborted', 'AbortError'));
    };
    signal.addEventListener('abort', abort);
    try {
      // header を足すと、bucket の CORS で拒否される
      request.open('PUT', url);
      request.send(body);
    } catch {
      // open の例外の message には URL が入る
      settle(new PartUploadError(0));
    }
  });
}
