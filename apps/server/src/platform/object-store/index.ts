// S3 の client(docs/design/detail/file-storage.md)。テナントを決める key はここで作る
export { contentDisposition } from './content-disposition.ts';
export { createS3ObjectStore, type S3ObjectStoreOptions } from './s3.ts';
export { objectsOf, scopeObjects, type TenantObjects, type TenantObjectsHandle } from './scoped.ts';
export type { ObjectStore, SignDownloadInput, SignPartInput, UploadedPart } from './types.ts';
