// 本物の S3 の API(local の Floci)で、署名付き URL と object の設定を確かめる
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { HeadObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { uploadPartSize } from '@groupware-lab/contract/common/file';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runTenantJob } from '../../src/platform/jobs/run.ts';
import { createS3ObjectStore } from '../../src/platform/object-store/index.ts';
import { storageJobs } from '../../src/platform/storage/index.ts';
import {
  attachFiles,
  completeUpload,
  createDownloadUrl,
  createPartUrls,
  deleteFiles,
  startUpload,
} from '../../src/platform/storage/service.ts';
import { withUser, type UserContext } from '../../src/platform/tenant/index.ts';
import { addUser, fakeHasher } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { createTestMailer } from '../support/jobs.ts';

const env = (name: string) => {
  const value = process.env[name];
  if (!value) {
    throw new Error(`${name} がありません。npm run test:s3 で実行してください`);
  }
  return value;
};
const endpoint = env('AWS_ENDPOINT_URL');
const publicEndpoint = env('S3_PUBLIC_ENDPOINT_URL');
// 実 AWS に接続しない
for (const url of [endpoint, publicEndpoint]) {
  if (!url.startsWith('http://127.0.0.1:')) throw new Error('接続先が local ではありません');
}
const region = env('AWS_REGION');
const bucket = env('FILES_BUCKET');
const appOrigin = env('APP_ORIGIN');

const client = new S3Client({ region, endpoint, forcePathStyle: true });

let cluster: TestCluster;
let tenant: TestTenant;
let ctx: UserContext;

beforeAll(async () => {
  const store = createS3ObjectStore({ region, endpoint, publicEndpoint, bucket });
  const created = await createTestTenants(1, {}, store);
  cluster = created;
  [tenant] = created.tenants as [TestTenant];
  const user = await addUser(tenant, { hasher: fakeHasher().hasher });
  ctx = withUser(await tenant.open(), { id: user.id, permissions: new Set() });
});

afterAll(async () => {
  client.destroy();
  await cluster.close();
});

const keyOf = (fileId: string) => `tenants/${tenant.id}/files/${fileId}`;
const head = (fileId: string) =>
  client.send(new HeadObjectCommand({ Bucket: bucket, Key: keyOf(fileId) }));
const put = (url: string, body: Uint8Array<ArrayBuffer>) =>
  fetch(url, { method: 'PUT', body, headers: { origin: appOrigin } });
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

async function start(size: number, fileName = 'a.txt') {
  const { fileId, partCount } = await startUpload(ctx, { purpose: 'bbs', fileName, size });
  const numbers = Array.from({ length: partCount }, (_, i) => i + 1);
  const { parts } = await createPartUrls(ctx, fileId, numbers);
  return { fileId, urls: parts.map((part) => part.url) };
}

async function upload(body: Uint8Array<ArrayBuffer>, fileName?: string) {
  const { fileId, urls } = await start(body.byteLength, fileName);
  for (const [i, url] of urls.entries()) {
    const response = await put(url, body.slice(i * uploadPartSize, (i + 1) * uploadPartSize));
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(appOrigin);
  }
  await completeUpload(ctx, fileId);
  return { fileId, urls };
}

const attach = (fileId: string) =>
  ctx.db.transaction((tx) => attachFiles(ctx, tx, { purpose: 'bbs', fileIds: [fileId] }));

const downloadUrl = async (fileId: string) =>
  (await createDownloadUrl(ctx, { purpose: 'bbs', fileId })).url;

describe('S3', () => {
  it('2 つの part で送り、同じ内容をダウンロードとして受け取る', async () => {
    const body = new Uint8Array(randomBytes(20 * 1024 * 1024));
    const { fileId, urls } = await upload(body, '会議 資料.html');
    expect(urls).toHaveLength(2);
    await attach(fileId);

    const response = await fetch(await downloadUrl(fileId));

    expect(response.status).toBe(200);
    expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(sha256(body));
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="_____.html"; filename*=UTF-8''%E4%BC%9A%E8%AD%B0%20%E8%B3%87%E6%96%99.html`,
    );
    expect(response.headers.get('content-type')).toBe('application/octet-stream');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const object = await head(fileId);
    expect(object.StorageClass).toBe('INTELLIGENT_TIERING');
    expect(object.ContentType).toBe('application/octet-stream');
    expect(object.ContentLength).toBe(body.byteLength);

    // 完成した後は、送信用の URL で差し替えられない
    const again = await put(urls[1] ?? '', body.slice(uploadPartSize));
    expect(again.status).toBe(404);
  });

  it('0 byte', async () => {
    const { fileId } = await upload(new Uint8Array(0));
    await attach(fileId);
    const response = await fetch(await downloadUrl(fileId));
    expect([response.status, (await response.arrayBuffer()).byteLength]).toEqual([200, 0]);
  });

  it('申告と違う大きさと、URL の改変は拒否する', async () => {
    const { fileId, urls } = await start(5);
    const [url = ''] = urls;
    const body = new TextEncoder().encode('hello');

    expect((await put(url, new TextEncoder().encode('hello!'))).status).toBe(403);
    expect((await put(url.replace('partNumber=1', 'partNumber=2'), body)).status).toBe(403);
    expect((await put(url.replace(fileId, randomUUID()), body)).status).toBe(403);
    expect((await fetch(url)).status).toBe(403);
    expect((await put(url, body)).status).toBe(200);
    await completeUpload(ctx, fileId);
    await attach(fileId);

    const download = await downloadUrl(fileId);
    const versionId = new URL(download).searchParams.get('versionId') ?? '';
    expect(versionId).not.toBe('');
    for (const tampered of [
      download.replace(fileId, randomUUID()),
      download.replace('attachment', 'inline'),
      download.replace(`versionId=${versionId}`, `versionId=${randomUUID()}`),
    ]) {
      expect(tampered).not.toBe(download);
      expect((await fetch(tampered)).status).toBe(403);
    }
    expect((await fetch(download, { method: 'DELETE' })).status).toBe(403);
    expect((await fetch(download)).status).toBe(200);
  });

  it('CORS は、画面の origin の PUT だけを許す', async () => {
    const {
      urls: [url = ''],
    } = await start(5);
    const preflight = async (origin: string, method: string, headers?: string) => {
      const response = await fetch(url, {
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': method,
          ...(headers !== undefined && { 'access-control-request-headers': headers }),
        },
      });
      return [response.status, response.headers.get('access-control-allow-origin')];
    };

    expect(await preflight(appOrigin, 'PUT')).toEqual([200, appOrigin]);
    expect(await preflight(appOrigin, 'DELETE')).toEqual([403, null]);
    expect(await preflight(appOrigin, 'PUT', 'x-extra')).toEqual([403, null]);
    expect(await preflight('http://127.0.0.1:1', 'PUT')).toEqual([403, null]);
  });

  it('掃除で object が消える', async () => {
    const { fileId } = await upload(new TextEncoder().encode('bye'));
    await attach(fileId);
    await ctx.db.transaction((tx) => deleteFiles(ctx, tx, { purpose: 'bbs', fileIds: [fileId] }));
    const later = new Date(ctx.now.getTime() + 31 * 24 * 60 * 60 * 1000);

    await runTenantJob(
      storageJobs[0],
      Object.freeze({ ...ctx, now: later }),
      {},
      { mailer: createTestMailer().mailer, signal: new AbortController().signal },
    );

    // 現在の版は削除の印になる。旧版は lifecycle が消す
    await expect(head(fileId)).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
    const { rows } = await tenant.ops.query('SELECT status FROM files WHERE id = $1', [fileId]);
    expect(rows).toEqual([{ status: 'purged' }]);
    await expect(downloadUrl(fileId)).rejects.toMatchObject({ code: 'not_found' });
  });
});
