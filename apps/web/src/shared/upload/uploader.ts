import type {
  FileSummary,
  StartUploadInput,
  StartUploadOutput,
} from '@groupware-lab/contract/common/file';
import { ApiError, isNetworkError } from '../api/error.ts';
import { completeUpload, discardUpload, fetchPartUrls } from './api.ts';
import { PartUploadError, putPart } from './put-part.ts';

export interface UploadOptions {
  signal: AbortSignal;
  onProgress: (sentBytes: number) => void;
}

export type UploadFile = (file: File, options: UploadOptions) => Promise<FileSummary>;

const parallelParts = 3;
const maxRetries = 3;
const retryBaseMs = 1000;

function isRetryable(error: unknown): boolean {
  if (error instanceof PartUploadError) return true;
  if (error instanceof ApiError) return error.status >= 500;
  return isNetworkError(error);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

async function withRetry<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  for (let retried = 0; ; retried += 1) {
    signal.throwIfAborted();
    try {
      return await run();
    } catch (error) {
      signal.throwIfAborted();
      if (retried === maxRetries || !isRetryable(error)) throw error;
      await sleep(retryBaseMs * 2 ** retried, signal);
    }
  }
}

async function sendParts(
  file: File,
  { fileId, partSize, partCount }: StartUploadOutput,
  { signal, onProgress }: UploadOptions,
): Promise<void> {
  // 1 つの part が失敗したら、ほかの part も止める
  const failed = new AbortController();
  const stop = AbortSignal.any([signal, failed.signal]);
  const sent = new Map<number, number>();
  const report = (partNumber: number, bytes: number) => {
    sent.set(partNumber, bytes);
    onProgress([...sent.values()].reduce((total, value) => total + value, 0));
  };

  const sendPart = (partNumber: number) => {
    const body = file.slice((partNumber - 1) * partSize, partNumber * partSize);
    return withRetry(stop, async () => {
      report(partNumber, 0);
      // URL には期限があるため、送る直前に取る
      const { parts } = await fetchPartUrls(fileId, { partNumbers: [partNumber] }, stop);
      const url = parts.find((part) => part.partNumber === partNumber)?.url;
      if (url === undefined) throw new Error('part の URL がありません');
      await putPart(url, body, {
        signal: stop,
        onProgress: (bytes) => {
          report(partNumber, Math.min(bytes, body.size));
        },
      });
      report(partNumber, body.size);
    });
  };

  let next = 1;
  let failure: { error: unknown } | undefined;
  const worker = async () => {
    while (next <= partCount && !stop.aborted) {
      const partNumber = next;
      next += 1;
      try {
        await sendPart(partNumber);
      } catch (error) {
        failure ??= { error };
        failed.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallelParts, partCount) }, worker));
  signal.throwIfAborted();
  if (failure) throw failure.error;
}

export function createUploader({
  start,
}: {
  /** 機能ごとの、送信を始める API */
  start: (input: StartUploadInput) => Promise<StartUploadOutput>;
}): UploadFile {
  return async (file, options) => {
    const { signal } = options;
    signal.throwIfAborted();
    // 中止すると file ID が分からず取り消せないため、start には signal を渡さない
    const started = await start({ fileName: file.name, size: file.size });
    try {
      await sendParts(file, started, options);
      const summary = await withRetry(signal, () => completeUpload(started.fileId, signal));
      signal.throwIfAborted();
      return summary;
    } catch (error) {
      discardUpload(started.fileId);
      throw error;
    }
  };
}
