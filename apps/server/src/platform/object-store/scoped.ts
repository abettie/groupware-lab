// テナントの object の操作。key を作る場所はここだけに置く
import { assertContext } from '../db/index.ts';
import type { ObjectStore, SignDownloadInput, SignPartInput, UploadedPart } from './types.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** file ID だけを受け取る、1 つのテナントの操作 */
export interface TenantObjects {
  createUpload(fileId: string): Promise<string>;
  listParts(
    fileId: string,
    uploadId: string,
    signal?: AbortSignal,
  ): Promise<UploadedPart[] | undefined>;
  completeUpload(
    fileId: string,
    uploadId: string,
    parts: readonly UploadedPart[],
    signal?: AbortSignal,
  ): Promise<boolean>;
  abortUpload(fileId: string, uploadId: string, signal?: AbortSignal): Promise<void>;
  head(
    fileId: string,
    signal?: AbortSignal,
  ): Promise<{ size: number; versionId: string } | undefined>;
  deleteObject(fileId: string, signal?: AbortSignal): Promise<void>;
  signPart(fileId: string, input: SignPartInput): Promise<string>;
  signDownload(fileId: string, input: SignDownloadInput): Promise<string>;
}

declare const handleBrand: unique symbol;

/** context が持つ値。中身は objectsOf だけが取り出せる */
export interface TenantObjectsHandle {
  readonly [handleBrand]: true;
}

const operations = new WeakMap<TenantObjectsHandle, TenantObjects>();

export function scopeObjects(store: ObjectStore, tenantId: string): TenantObjectsHandle {
  if (!UUID.test(tenantId)) throw new Error('tenant ID の形式が違います');
  const prefix = `tenants/${tenantId}/`;
  const keyOf = (fileId: string) => {
    if (!UUID.test(fileId)) throw new Error('file ID の形式が違います');
    const key = `${prefix}files/${fileId}`;
    if (!key.startsWith(prefix)) throw new Error('key が自テナントのものではありません');
    return key;
  };
  // async にして、key の誤りも reject にする
  const scoped: TenantObjects = {
    createUpload: async (fileId) => store.createUpload(keyOf(fileId)),
    listParts: async (fileId, uploadId, signal) => store.listParts(keyOf(fileId), uploadId, signal),
    completeUpload: async (fileId, uploadId, parts, signal) =>
      store.completeUpload(keyOf(fileId), uploadId, parts, signal),
    abortUpload: async (fileId, uploadId, signal) =>
      store.abortUpload(keyOf(fileId), uploadId, signal),
    head: async (fileId, signal) => store.head(keyOf(fileId), signal),
    deleteObject: async (fileId, signal) => store.deleteObject(keyOf(fileId), signal),
    signPart: async (fileId, input) => store.signPart({ ...input, key: keyOf(fileId) }),
    signDownload: async (fileId, input) => store.signDownload({ ...input, key: keyOf(fileId) }),
  };
  const handle = Object.freeze({}) as TenantObjectsHandle;
  operations.set(handle, Object.freeze(scoped));
  return handle;
}

/** ctx の tenant、db、objects の組を確かめてから、操作を返す */
export function objectsOf(ctx: {
  readonly tenant: object;
  readonly db: object;
  readonly objects: TenantObjectsHandle;
}): TenantObjects {
  assertContext(ctx);
  const scoped = operations.get(ctx.objects);
  if (!scoped) throw new Error('context の objects が正しくありません');
  return scoped;
}
