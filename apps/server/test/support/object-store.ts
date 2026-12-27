// memory の ObjectStore。S3 の分割送信、版、If-None-Match を再現する
import { createHash, randomUUID } from 'node:crypto';
import type { ObjectStore, UploadedPart } from '../../src/platform/object-store/index.ts';

export type StoreOperation = keyof Omit<ObjectStore, 'uploadOrigin'>;

interface Upload {
  readonly key: string;
  readonly parts: Map<number, { etag: string; size: number }>;
}

export interface MemoryObjectStore extends ObjectStore {
  /** 現在の版。削除すると消える */
  readonly objects: Map<string, { size: number; versionId: string }>;
  /** 完成も中止もしていない分割送信 */
  readonly uploads: Map<string, Upload>;
  readonly calls: { operation: StoreOperation; key: string }[];
  /** ブラウザーの PUT。signPart の URL に送る。size を省くと署名どおりにする */
  put(url: string, size?: number): void;
  /**
   * 指定した操作を失敗させる。after は、操作を行った後に失敗する(応答だけが届かない)。
   * 戻り値を呼ぶと元に戻る
   */
  fail(operation: StoreOperation, options?: { key?: string; after?: boolean }): () => void;
  /** 指定した操作の前に run を待つ。戻り値を呼ぶと元に戻る */
  before(operation: StoreOperation, run: (key: string) => Promise<void>): () => void;
}

export function createMemoryObjectStore(origin = 'https://files.test'): MemoryObjectStore {
  const objects: MemoryObjectStore['objects'] = new Map();
  const uploads: MemoryObjectStore['uploads'] = new Map();
  const calls: MemoryObjectStore['calls'] = [];
  const failures = new Set<{ operation: StoreOperation; key?: string; after?: boolean }>();
  const hooks = new Set<{ operation: StoreOperation; run: (key: string) => Promise<void> }>();

  async function call<T>(operation: StoreOperation, key: string, run: () => T): Promise<T> {
    calls.push({ operation, key });
    for (const hook of hooks) if (hook.operation === operation) await hook.run(key);
    const failure = [...failures].find(
      (f) => f.operation === operation && (f.key === undefined || f.key === key),
    );
    if (failure && !failure.after) throw new Error(`object store の失敗: ${operation}`);
    const result = run();
    if (failure) throw new Error(`object store の失敗: ${operation}`);
    return result;
  }

  const find = (key: string, uploadId: string) => {
    const upload = uploads.get(uploadId);
    return upload?.key === key ? upload : undefined;
  };
  const urlOf = (key: string, query: Record<string, string>) =>
    `${origin}/${key}?${new URLSearchParams(query).toString()}`;

  return {
    uploadOrigin: origin,
    objects,
    uploads,
    calls,
    createUpload: (key) =>
      call('createUpload', key, () => {
        const uploadId = randomUUID();
        uploads.set(uploadId, { key, parts: new Map() });
        return uploadId;
      }),
    listParts: (key, uploadId) =>
      call('listParts', key, (): UploadedPart[] | undefined => {
        const upload = find(key, uploadId);
        return upload && [...upload.parts].map(([partNumber, part]) => ({ partNumber, ...part }));
      }),
    completeUpload: (key, uploadId, parts) =>
      call('completeUpload', key, () => {
        const upload = find(key, uploadId);
        if (!upload || objects.has(key)) return false;
        if (parts.some((part) => upload.parts.get(part.partNumber)?.etag !== part.etag)) {
          return false;
        }
        const size = parts.reduce((sum, part) => sum + part.size, 0);
        objects.set(key, { size, versionId: randomUUID() });
        uploads.delete(uploadId);
        return true;
      }),
    abortUpload: (key, uploadId) =>
      call('abortUpload', key, () => {
        if (find(key, uploadId)) uploads.delete(uploadId);
      }),
    head: (key) => call('head', key, () => objects.get(key)),
    deleteObject: (key) => call('deleteObject', key, () => void objects.delete(key)),
    signPart: ({ key, uploadId, partNumber, size }) =>
      call('signPart', key, () =>
        urlOf(key, { uploadId, partNumber: String(partNumber), size: String(size) }),
      ),
    signDownload: ({ key, versionId, fileName }) =>
      call('signDownload', key, () => urlOf(key, { versionId, fileName })),
    put(url, size) {
      const { pathname, searchParams } = new URL(url);
      const uploadId = searchParams.get('uploadId') ?? '';
      const upload = find(pathname.slice(1), uploadId);
      if (!upload) throw new Error('NoSuchUpload');
      const bytes = size ?? Number(searchParams.get('size'));
      const etag = createHash('sha256').update(randomUUID()).digest('hex');
      upload.parts.set(Number(searchParams.get('partNumber')), { etag, size: bytes });
    },
    fail(operation, options = {}) {
      const failure = { operation, ...options };
      failures.add(failure);
      return () => void failures.delete(failure);
    },
    before(operation, run) {
      const hook = { operation, run };
      hooks.add(hook);
      return () => void hooks.delete(hook);
    },
  };
}

/** cluster の既定。test file ごとに 1 つで、分離テストの case からも参照する */
export const testObjectStore = createMemoryObjectStore();
