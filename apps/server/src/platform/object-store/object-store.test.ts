import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  contentDisposition,
  createS3ObjectStore,
  scopeObjects,
  type ObjectStore,
} from './index.ts';

const region = 'ap-northeast-1';
const bucket = 'gwlab-files-test';
const sign = async (store: ObjectStore) => [
  await store.signPart({ key: 'tenants/t/files/f', uploadId: 'u', partNumber: 1, size: 5 }),
  await store.signDownload({ key: 'tenants/t/files/f', versionId: 'v', fileName: '会議.pdf' }),
];

beforeEach(() => {
  // 署名に使う偽の認証情報。通信はしない
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'test');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test');
  vi.stubEnv('AWS_SESSION_TOKEN', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('createS3ObjectStore', () => {
  it('AWS では、署名した URL の origin が uploadOrigin と一致する', async () => {
    const store = createS3ObjectStore({ region, bucket });

    expect(store.uploadOrigin).toBe(`https://${bucket}.s3.${region}.amazonaws.com`);
    for (const url of await sign(store)) expect(new URL(url).origin).toBe(store.uploadOrigin);
  });

  it('local では publicEndpoint の URL を作り、AWS_ENDPOINT_URL_S3 に上書きされない', async () => {
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'http://127.0.0.1:1');
    const publicEndpoint = 'http://127.0.0.1:4566';
    const store = createS3ObjectStore({
      region,
      endpoint: 'http://gwlab-0-floci:4566',
      publicEndpoint,
      bucket,
    });

    expect(store.uploadOrigin).toBe(publicEndpoint);
    for (const url of await sign(store)) expect(new URL(url).origin).toBe(publicEndpoint);
  });

  it('API の呼び出しも、指定した endpoint に送る', async () => {
    const paths: string[] = [];
    const server = createServer((request, response) => {
      paths.push(request.url ?? '');
      request.resume();
      response.end(
        '<InitiateMultipartUploadResult><UploadId>u</UploadId></InitiateMultipartUploadResult>',
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    vi.stubEnv('AWS_ENDPOINT_URL_S3', 'http://127.0.0.1:1');
    const endpoint = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    try {
      const store = createS3ObjectStore({ region, endpoint, bucket });
      expect(await store.createUpload('tenants/t/files/f')).toBe('u');
    } finally {
      server.closeAllConnections();
      server.close();
    }
    expect(paths).toEqual([`/${bucket}/tenants/t/files/f?uploads=`]);
  });

  it('part の URL は大きさを署名に含めて 15 分、取得の URL は版を固定して 5 分', async () => {
    const [part, download] = (await sign(createS3ObjectStore({ region, bucket }))).map(
      (url) => new URL(url).searchParams,
    );

    expect(part?.get('X-Amz-Expires')).toBe('900');
    expect(part?.get('X-Amz-SignedHeaders')).toBe('content-length;host');
    expect(download?.get('X-Amz-Expires')).toBe('300');
    expect(download?.get('versionId')).toBe('v');
    expect(download?.get('response-content-type')).toBe('application/octet-stream');
    expect(download?.get('response-cache-control')).toBe('no-store');
    expect(download?.get('response-content-disposition')).toBe(contentDisposition('会議.pdf'));
  });
});

describe('contentDisposition', () => {
  it.each([
    ['report-1.pdf', 'report-1.pdf', 'report-1.pdf'],
    ['a b"; x=\r\n.txt', 'a_b___x___.txt', 'a%20b%22%3B%20x%3D%0D%0A.txt'],
    ['会議😀.pdf', '___.pdf', '%E4%BC%9A%E8%AD%B0%F0%9F%98%80.pdf'],
    ["'()*!.txt", '_____.txt', '%27%28%29%2A%21.txt'],
  ])('%j', (name, ascii, encoded) => {
    expect(contentDisposition(name)).toBe(
      `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    );
  });
});

describe('scopeObjects', () => {
  const store = createS3ObjectStore({ region, bucket });

  it.each(['', 't', '../other', '0190a000-0000-7000-8000-00000000000A/..'])(
    'tenant ID の %j は拒否する',
    (tenantId) => {
      expect(() => scopeObjects(store, tenantId)).toThrow('tenant ID');
    },
  );
});
