// ファイルの送信、添付、取得を、本物の DB と memory の ObjectStore で確かめる
import { randomUUID } from 'node:crypto';
import {
  DownloadOutput,
  filePurposes,
  StartUploadInput,
  StartUploadOutput,
  uploadPartSize,
  type FilePurpose,
} from '@groupware-lab/contract/common/file';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { authRoutes } from '../../src/platform/auth/index.ts';
import { AppError, defineRoute } from '../../src/platform/http/index.ts';
import { runTenantJob } from '../../src/platform/jobs/run.ts';
import { storageJobs, storageRoutes } from '../../src/platform/storage/index.ts';
import { files } from '../../src/platform/storage/schema.ts';
import {
  attachFiles,
  cancelUpload,
  completeUpload,
  createDownloadUrl,
  createPartUrls,
  deleteFiles,
  findFiles,
  startUpload,
} from '../../src/platform/storage/service.ts';
import { withUser, type UserContext } from '../../src/platform/tenant/index.ts';
import { addUser, createAuthFixture, fakeHasher } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { snapshot } from '../support/isolation.ts';
import { createTestMailer } from '../support/jobs.ts';
import { testObjectStore as store } from '../support/object-store.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
});

afterAll(() => cluster.close());

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T = new Date('2030-01-01T00:00:00.000Z');
const later = (ms: number) => new Date(T.getTime() + ms);
const at = <C extends UserContext>(ctx: C, now: Date): C => Object.freeze({ ...ctx, now });

async function actor(tenant: TestTenant): Promise<UserContext> {
  const user = await addUser(tenant, { hasher: fakeHasher().hasher });
  const ctx = withUser(await tenant.open(), { id: user.id, permissions: new Set() });
  return at(ctx, T);
}

interface Options {
  size?: number;
  purpose?: FilePurpose;
  fileName?: string;
}

async function start(ctx: UserContext, options: Options = {}) {
  const { size = 5, purpose = 'bbs', fileName = `f-${randomUUID()}.txt` } = options;
  return startUpload(ctx, { purpose, fileName, size });
}

/** すべての part をブラウザーの代わりに送る */
async function send(ctx: UserContext, fileId: string, partCount: number) {
  const numbers = Array.from({ length: partCount }, (_, i) => i + 1);
  const { parts } = await createPartUrls(ctx, fileId, numbers);
  for (const { url } of parts) store.put(url);
  return parts;
}

async function upload(ctx: UserContext, options: Options = {}): Promise<string> {
  const { fileId, partCount } = await start(ctx, options);
  await send(ctx, fileId, partCount);
  await completeUpload(ctx, fileId);
  return fileId;
}

const attach = (ctx: UserContext, fileIds: string[], purpose: FilePurpose = 'bbs') =>
  ctx.db.transaction((tx) => attachFiles(ctx, tx, { purpose, fileIds }));
const remove = (ctx: UserContext, fileIds: string[], purpose: FilePurpose = 'bbs') =>
  ctx.db.transaction((tx) => deleteFiles(ctx, tx, { purpose, fileIds }));

const [purgeJob] = storageJobs;

async function purge(tenant: TestTenant, now: Date) {
  const ctx = Object.freeze({ ...(await tenant.open()), now });
  await runTenantJob(
    purgeJob,
    ctx,
    {},
    {
      mailer: createTestMailer().mailer,
      signal: new AbortController().signal,
    },
  );
}

const keyOf = (tenant: TestTenant, fileId: string) => `tenants/${tenant.id}/files/${fileId}`;

async function row(tenant: TestTenant, fileId: string) {
  const result = await tenant.ops.query<{
    status: string;
    upload_id: string | null;
    version_id: string | null;
    attached_at: Date | null;
    deleted_at: Date | null;
    purged_at: Date | null;
  }>('SELECT * FROM files WHERE id = $1', [fileId]);
  const [found] = result.rows;
  if (!found) throw new Error('行がありません');
  return found;
}

/** 上限のテストのための行を、直接足す */
async function insertRows(
  tenant: TestTenant,
  userId: string,
  { count = 1, size = 1, createdAt = T, status = 'available', attached = false, deleted = false },
) {
  await tenant.ops.query(
    `INSERT INTO files (purpose, name, status, size_bytes, version_id, created_by, created_at,
       attached_at, deleted_at)
     SELECT 'bbs', 'x', $1, $2, 'v', $3, $4, $5, $6 FROM generate_series(1, $7::int)`,
    [
      status,
      size,
      userId,
      createdAt,
      attached ? createdAt : null,
      deleted ? createdAt : null,
      count,
    ],
  );
}

const code = (value: string) => ({ code: value });

/** DB と object store が変わらないことを確かめる */
async function unchanged(tenant: TestTenant, run: () => Promise<void>) {
  const state = async () => ({
    db: await snapshot(tenant.ops),
    objects: [...store.objects.keys()],
    uploads: [...store.uploads.values()].map((u) => [u.key, [...u.parts]]),
  });
  const before = await state();
  await run();
  expect(await state()).toEqual(before);
}

describe('送信、添付、取得、削除', () => {
  it('一通りの流れと、30 日後の実体の削除', async () => {
    const ctx = await actor(a);
    const fileId = await upload(ctx, { fileName: '会議.pdf' });
    const summary = { id: fileId, name: '会議.pdf', size: 5 };
    expect(await completeUpload(ctx, fileId)).toEqual(summary);
    expect(store.objects.get(keyOf(a, fileId))?.size).toBe(5);

    expect(await attach(ctx, [fileId.toUpperCase()])).toEqual([summary]);
    const query = { purpose: 'bbs' as const, fileIds: [fileId] };
    expect(await findFiles(ctx, ctx.db, query)).toEqual([summary]);
    await ctx.db.transaction(async (tx) => {
      expect(await findFiles(ctx, tx, query)).toEqual([summary]);
    });
    const { url } = await createDownloadUrl(ctx, { purpose: 'bbs', fileId });
    const { pathname, searchParams } = new URL(url);
    expect(pathname).toBe(`/${keyOf(a, fileId)}`);
    expect(searchParams.get('fileName')).toBe('会議.pdf');
    expect(searchParams.get('versionId')).toBe((await row(a, fileId)).version_id);

    await remove(ctx, [fileId]);
    await remove(at(ctx, later(DAY)), [fileId]);
    expect((await row(a, fileId)).deleted_at).toEqual(T);
    expect(await findFiles(ctx, ctx.db, query)).toEqual([]);
    await expect(createDownloadUrl(ctx, { purpose: 'bbs', fileId })).rejects.toMatchObject(
      code('not_found'),
    );

    await purge(a, later(30 * DAY - 1));
    expect((await row(a, fileId)).status).toBe('available');
    await purge(a, later(30 * DAY));
    expect(await row(a, fileId)).toMatchObject({
      status: 'purged',
      upload_id: null,
      purged_at: later(30 * DAY),
    });
    expect(store.objects.has(keyOf(a, fileId))).toBe(false);
  });

  it('0 byte と、複数の part', async () => {
    const ctx = await actor(a);
    const empty = await upload(ctx, { size: 0 });
    expect(store.objects.get(keyOf(a, empty))?.size).toBe(0);

    const { fileId, partSize, partCount } = await start(ctx, { size: uploadPartSize + 3 });
    expect([partSize, partCount]).toEqual([uploadPartSize, 2]);
    const parts = await send(ctx, fileId, partCount);
    expect(parts.map(({ url }) => new URL(url).searchParams.get('size'))).toEqual([
      String(uploadPartSize),
      '3',
    ]);
    expect((await completeUpload(ctx, fileId)).size).toBe(uploadPartSize + 3);
    await expect(createPartUrls(ctx, fileId, [1])).rejects.toMatchObject(code('invalid_state'));
  });

  it('添付は、1 件でも条件に合わなければ、どれも添付しない', async () => {
    const ctx = await actor(a);
    const other = await actor(a);
    const good = await upload(ctx);
    const theirs = await upload(other);
    const otherPurpose = await upload(ctx, { purpose: 'message' });
    const incomplete = (await start(ctx)).fileId;
    const cancelled = await upload(ctx);
    await cancelUpload(ctx, cancelled);
    const attached = await upload(ctx);
    await attach(ctx, [attached]);
    const foreign = await upload(await actor(b));

    for (const bad of [theirs, otherPurpose, incomplete, cancelled, attached, foreign]) {
      await unchanged(a, async () => {
        await expect(attach(ctx, [good, bad])).rejects.toMatchObject(code('not_found'));
      });
    }
    await expect(attach(ctx, [good, good.toUpperCase()])).rejects.toThrow('重複');
    await expect(attach(ctx, [good, good])).rejects.not.toBeInstanceOf(AppError);
    expect(await attach(ctx, [])).toEqual([]);
    const second = await upload(ctx);
    expect((await attach(ctx, [second, good])).map((file) => file.id)).toEqual([second, good]);
  });

  it('取得は、添付済みで用途が同じものだけ', async () => {
    const ctx = await actor(a);
    const fileId = await upload(ctx);
    const get = (purpose: FilePurpose) => createDownloadUrl(ctx, { purpose, fileId });
    await expect(get('bbs')).rejects.toMatchObject(code('not_found'));
    await attach(ctx, [fileId]);
    await expect(get('message')).rejects.toMatchObject(code('not_found'));
    await expect(get('bbs')).resolves.toHaveProperty('url');
    // 別の用途としては消せない
    await remove(ctx, [fileId], 'message');
    expect((await row(a, fileId)).deleted_at).toBeNull();
  });

  it('files の行は消せない', async () => {
    const ctx = await actor(a);
    await start(ctx);
    await expect(ctx.db.delete(files)).rejects.toMatchObject({ cause: { code: '42501' } });
  });
});

describe('完了', () => {
  const incomplete = async (ctx: UserContext, fileId: string) => {
    await expect(completeUpload(ctx, fileId)).rejects.toMatchObject(code('upload_incomplete'));
    expect((await row(a, fileId)).status).toBe('uploading');
    expect(store.objects.has(keyOf(a, fileId))).toBe(false);
  };

  it('大きさの違い、part の不足と過多は upload_incomplete', async () => {
    const ctx = await actor(a);
    const wrongSize = (await start(ctx)).fileId;
    const [first] = (await createPartUrls(ctx, wrongSize, [1])).parts;
    store.put(first?.url ?? '', 4);
    await incomplete(ctx, wrongSize);

    const missing = (await start(ctx, { size: uploadPartSize + 1 })).fileId;
    await send(ctx, missing, 1);
    await incomplete(ctx, missing);

    const extra = (await start(ctx)).fileId;
    const [part] = await send(ctx, extra, 1);
    store.put((part?.url ?? '').replace('partNumber=1', 'partNumber=2'));
    await incomplete(ctx, extra);

    const nothing = (await start(ctx)).fileId;
    await incomplete(ctx, nothing);
    await expect(createPartUrls(ctx, nothing, [1, 2])).rejects.toMatchObject(
      code('invalid_request'),
    );
  });

  it('object の大きさが違えば upload_incomplete', async () => {
    const ctx = await actor(a);
    const { fileId } = await start(ctx);
    store.uploads.clear();
    store.objects.set(keyOf(a, fileId), { size: 6, versionId: 'other' });
    await expect(completeUpload(ctx, fileId)).rejects.toMatchObject(code('upload_incomplete'));
    expect((await row(a, fileId)).status).toBe('uploading');
  });

  it('object ができた後に失敗しても、やり直せる', async () => {
    const ctx = await actor(a);
    const { fileId, partCount } = await start(ctx);
    await send(ctx, fileId, partCount);
    const restore = store.fail('completeUpload', { after: true });
    await expect(completeUpload(ctx, fileId)).rejects.toThrow('失敗');
    restore();
    expect((await row(a, fileId)).status).toBe('uploading');

    expect((await completeUpload(ctx, fileId)).id).toBe(fileId);
    expect((await row(a, fileId)).status).toBe('available');
  });

  it('同時に完了しても、どちらも成功する', async () => {
    const ctx = await actor(a);
    const { fileId, partCount } = await start(ctx);
    await send(ctx, fileId, partCount);

    const results = await Promise.all([completeUpload(ctx, fileId), completeUpload(ctx, fileId)]);

    expect(results[0]).toEqual(results[1]);
    expect((await row(a, fileId)).version_id).toBe(store.objects.get(keyOf(a, fileId))?.versionId);
  });

  it('完了の途中で取り消すと not_found で、掃除が object を消す', async () => {
    const ctx = await actor(a);
    const { fileId, partCount } = await start(ctx);
    await send(ctx, fileId, partCount);
    const restore = store.before('head', () => cancelUpload(ctx, fileId));
    await expect(completeUpload(ctx, fileId)).rejects.toMatchObject(code('not_found'));
    restore();
    expect(store.objects.has(keyOf(a, fileId))).toBe(true);

    await purge(a, T);

    expect((await row(a, fileId)).status).toBe('purged');
    expect(store.objects.has(keyOf(a, fileId))).toBe(false);
  });
});

describe('API', () => {
  /** 添付先を持つ機能の代わり。posts は、添付先と見られる人 */
  const posts = new Map<string, { viewers: string[]; fileIds: string[] }>();
  const startRoute = defineRoute({
    method: 'post',
    path: '/api/posts/uploads',
    access: 'signed_in',
    audit: 'none',
    request: { json: StartUploadInput },
    response: StartUploadOutput,
    handler: (ctx, { json }) => startUpload(ctx, { purpose: 'bbs', ...json }),
  });
  const downloadRoute = defineRoute({
    method: 'get',
    path: '/api/posts/:postId/attachments/:fileId',
    access: 'signed_in',
    request: { params: z.strictObject({ postId: z.uuid(), fileId: z.uuid() }) },
    response: DownloadOutput,
    handler: (ctx, { params }) => {
      const post = posts.get(params.postId);
      if (!post?.viewers.includes(ctx.user.id) || !post.fileIds.includes(params.fileId)) {
        throw new AppError('not_found');
      }
      return createDownloadUrl(ctx, { purpose: 'bbs', fileId: params.fileId });
    },
  });

  async function signedIn() {
    const routes = [...authRoutes, ...storageRoutes, startRoute, downloadRoute];
    const fixture = createAuthFixture(cluster, { routes });
    const signIn = async () => {
      const user = await addUser(a);
      const cookie = await fixture.signIn(user);
      return { user, cookie };
    };
    const owner = await signIn();
    const other = await signIn();
    const res = await fixture.send('POST', '/api/posts/uploads', {
      cookie: owner.cookie,
      body: { fileName: 'a.txt', size: 5 },
    });
    expect(res.status).toBe(200);
    const { fileId } = StartUploadOutput.parse(await res.json());
    return { fixture, owner, other, fileId };
  }

  it('同じテナントの他人は、part、完了、取り消しができない', async () => {
    const { fixture, owner, other, fileId } = await signedIn();
    const base = `/api/uploads/${fileId}`;
    const requests = [
      ['POST', `${base}/parts`, { partNumbers: [1] }],
      ['POST', `${base}/complete`, undefined],
      ['DELETE', base, undefined],
    ] as const;
    for (const [method, path, body] of requests) {
      await unchanged(a, async () => {
        const { cookie } = other;
        expect((await fixture.send(method, path, { cookie, body })).status, path).toBe(404);
      });
    }

    const parts = await fixture.send('POST', `${base}/parts`, {
      cookie: owner.cookie,
      body: { partNumbers: [1] },
    });
    const { parts: urls } = (await parts.json()) as { parts: { url: string }[] };
    store.put(urls[0]?.url ?? '');
    const done = await fixture.send('POST', `${base}/complete`, { cookie: owner.cookie });
    expect(await done.json()).toEqual({ id: fileId, name: 'a.txt', size: 5 });
    expect((await fixture.send('DELETE', base, { cookie: owner.cookie })).status).toBe(204);
    expect((await fixture.send('DELETE', base, { cookie: owner.cookie })).status).toBe(404);
    expect((await fixture.send('POST', `${base}/complete`, { cookie: owner.cookie })).status).toBe(
      404,
    );
  });

  it('添付先を見られない人は取得できない', async () => {
    const { fixture, owner, other, fileId } = await signedIn();
    const ctx = withUser(await a.open(), { id: owner.user.id, permissions: new Set() });
    await send(ctx, fileId, 1);
    await completeUpload(ctx, fileId);
    await attach(ctx, [fileId]);
    const postId = randomUUID();
    posts.set(postId, { viewers: [owner.user.id], fileIds: [fileId] });
    const get = async (cookie: string) =>
      (await fixture.send('GET', `/api/posts/${postId}/attachments/${fileId}`, { cookie })).status;

    expect(await get(owner.cookie)).toBe(200);
    expect(await get(other.cookie)).toBe(404);
  });

  it('拒否する拡張子は、送信を始められない', async () => {
    const { fixture, owner } = await signedIn();
    await unchanged(a, async () => {
      const res = await fixture.send('POST', '/api/posts/uploads', {
        cookie: owner.cookie,
        body: { fileName: 'a.exe', size: 5 },
      });
      expect(res.status).toBe(400);
    });
    const ctx = await actor(a);
    await expect(start(ctx, { fileName: 'a.exe.' })).rejects.toMatchObject(code('invalid_request'));
  });
});

describe('上限', () => {
  it('用途ごとの大きさ', async () => {
    const ctx = await actor(a);
    const { maxBytes } = filePurposes.bbs;
    await expect(start(ctx, { size: maxBytes + 1 })).rejects.toMatchObject(
      code('payload_too_large'),
    );
    await expect(start(ctx, { size: maxBytes })).resolves.toHaveProperty('fileId');
    await expect(start(ctx, { size: maxBytes + 1, purpose: 'file' })).resolves.toHaveProperty(
      'fileId',
    );
  });

  it('1 人が 24 時間で始められる、添付していない送信は 100 件', async () => {
    const ctx = await actor(a);
    const id = ctx.user.id;
    await insertRows(a, id, { count: 1, createdAt: later(-DAY + HOUR), deleted: true });
    await insertRows(a, id, { count: 98, status: 'purged' });
    // 数えないもの
    await insertRows(a, id, { count: 5, attached: true });
    await insertRows(a, id, { count: 5, createdAt: later(-DAY) });
    await start(ctx);

    await expect(start(ctx)).rejects.toMatchObject({
      code: 'rate_limited',
      retryAfterSeconds: 3600,
    });
    await expect(start(at(ctx, later(HOUR)))).resolves.toHaveProperty('fileId');
    await expect(start(await actor(a))).resolves.toHaveProperty('fileId');
  });

  it('1 人の添付していない送信の大きさは、合わせて 20 GiB', async () => {
    const tenant = await cluster.addTenant();
    const ctx = await actor(tenant);
    const size = filePurposes.file.maxBytes;
    const big = (who: UserContext) => start(who, { size, purpose: 'file' });
    const fileIds: string[] = [];
    for (let i = 0; i < 10; i++) fileIds.push((await big(at(ctx, later(i * HOUR)))).fileId);
    const [first = '', second = ''] = fileIds;
    const eleventh = at(ctx, later(10 * HOUR));
    // 一番古い送信が 24 時間を過ぎるまで
    const limited = { code: 'rate_limited', retryAfterSeconds: 14 * 60 * 60 };
    await expect(big(eleventh)).rejects.toMatchObject(limited);

    await cancelUpload(ctx, first);
    await expect(big(eleventh)).rejects.toMatchObject(limited);
    await expect(big(await actor(tenant))).resolves.toHaveProperty('fileId');

    await send(ctx, second, size / uploadPartSize);
    await completeUpload(ctx, second);
    await attach(ctx, [second], 'file');
    await expect(big(eleventh)).resolves.toHaveProperty('fileId');
    await expect(big(eleventh)).rejects.toMatchObject(limited);
  });

  it('テナントの合計は 2.5 TB で、同時に始めても超えない', async () => {
    const tenant = await cluster.addTenant();
    const ctx = await actor(tenant);
    const max = 2.5 * 1024 ** 4;
    await insertRows(tenant, ctx.user.id, { size: max, status: 'purged', attached: true });
    await insertRows(tenant, ctx.user.id, { size: max - 10, attached: true });
    await expect(start(ctx, { size: 11 })).rejects.toMatchObject(code('payload_too_large'));

    const results = await Promise.allSettled([start(ctx, { size: 6 }), start(ctx, { size: 6 })]);

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(start(ctx, { size: 4 })).resolves.toHaveProperty('fileId');
    await expect(start(ctx, { size: 1 })).rejects.toMatchObject(code('payload_too_large'));
  });
});

describe('掃除', () => {
  it('添付しないファイルは 24 時間、取り消したものはすぐに消し、使用中は消さない', async () => {
    const ctx = await actor(a);
    const pending = (await start(ctx)).fileId;
    const unattached = await upload(ctx);
    const cancelled = await upload(ctx);
    await cancelUpload(ctx, cancelled);
    const used = await upload(ctx);
    await attach(ctx, [used]);
    const uploadId = (await row(a, pending)).upload_id ?? '';

    await purge(a, later(DAY - 1));
    expect((await row(a, cancelled)).status).toBe('purged');
    expect((await row(a, pending)).status).toBe('uploading');
    expect((await row(a, unattached)).status).toBe('available');

    await purge(a, later(DAY));
    expect((await row(a, pending)).status).toBe('purged');
    expect(store.uploads.has(uploadId)).toBe(false);
    expect((await row(a, unattached)).status).toBe('purged');
    expect(store.objects.has(keyOf(a, unattached))).toBe(false);

    await purge(a, later(3650 * DAY));
    expect((await row(a, used)).status).toBe('available');
    expect(store.objects.has(keyOf(a, used))).toBe(true);
  });

  it('添付の transaction の途中の行は消さない', async () => {
    const ctx = await actor(a);
    const fileId = await upload(ctx);
    let locked = () => {};
    let release = () => {};
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    const attaching = ctx.db.transaction(async (tx) => {
      await attachFiles(ctx, tx, { purpose: 'bbs', fileIds: [fileId] });
      locked();
      await released;
    });
    await isLocked;

    await purge(a, later(2 * DAY)).finally(release);
    await attaching;

    expect((await row(a, fileId)).status).toBe('available');
    expect(store.objects.has(keyOf(a, fileId))).toBe(true);
  });

  it('purging にした後は添付できず、失敗した分は次の回が消す', async () => {
    const ctx = await actor(a);
    const failing = await upload(ctx);
    const other = await upload(ctx);
    const restore = store.fail('deleteObject', { key: keyOf(a, failing) });

    await expect(purge(a, later(2 * DAY))).rejects.toThrow('削除できないファイル');

    expect((await row(a, other)).status).toBe('purged');
    expect((await row(a, failing)).status).toBe('purging');
    await expect(attach(ctx, [failing])).rejects.toMatchObject(code('not_found'));
    await expect(completeUpload(ctx, failing)).rejects.toMatchObject(code('not_found'));
    await expect(cancelUpload(ctx, failing)).rejects.toMatchObject(code('not_found'));
    restore();
    // 期限の前の時刻でも、途中の行は続ける
    await purge(a, T);
    expect((await row(a, failing)).status).toBe('purged');
  });

  it('1 batch を超える件数を、失敗があっても 1 回で処理する', async () => {
    const ctx = await actor(a);
    await insertRows(a, ctx.user.id, { count: 250, deleted: true });
    const count = async (status: string) => {
      const result = await a.ops.query<{ count: number }>(
        'SELECT count(*)::int AS count FROM files WHERE created_by = $1 AND status = $2',
        [ctx.user.id, status],
      );
      return result.rows[0]?.count;
    };
    const { rows } = await a.ops.query<{ id: string }>(
      'SELECT id FROM files WHERE created_by = $1 ORDER BY id LIMIT 1',
      [ctx.user.id],
    );
    const key = keyOf(a, rows[0]?.id ?? '');
    const restore = store.fail('deleteObject', { key });
    const calls = store.calls.length;

    await expect(purge(a, T)).rejects.toThrow('削除できないファイル');

    restore();
    expect([await count('purged'), await count('purging')]).toEqual([249, 1]);
    const tried = store.calls.slice(calls).filter((call) => call.key === key);
    expect(tried).toHaveLength(1);
  });

  it('同時に動いても、すべて消える', async () => {
    const ctx = await actor(a);
    const ids = await Promise.all(Array.from({ length: 5 }, () => upload(ctx)));

    await Promise.all([purge(a, later(2 * DAY)), purge(a, later(2 * DAY))]);

    for (const id of ids) {
      expect((await row(a, id)).status).toBe('purged');
      expect(store.objects.has(keyOf(a, id))).toBe(false);
    }
  });

  it('テナント A の掃除は、B の object を消さない', async () => {
    const fileId = await upload(await actor(b));

    await purge(a, later(3650 * DAY));

    expect((await row(b, fileId)).status).toBe('available');
    expect(store.objects.has(keyOf(b, fileId))).toBe(true);
  });
});
