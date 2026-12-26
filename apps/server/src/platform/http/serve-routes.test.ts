import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { TenantUnavailableError } from '../tenant/index.ts';
import { createApp } from './app.ts';
import { defineRoute, type AnyRoute } from './define-route.ts';
import { AppError, describeError } from './error.ts';
import type { ServeOptions } from './serve-routes.ts';

// context の値の組の検査は、本物の context が必要なので test/db/context.test.ts で確かめる
vi.mock('../tenant/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertContext: () => {},
}));

const now = new Date('2026-01-01T00:00:00.000Z');
const user = { now, user: { permissions: new Set(['bbs.use']) } };
const system = { now, systemAdmin: { id: 'a' } };

const Text = z.string().max(100);
const PostInput = z.strictObject({ title: Text.min(1), tags: z.array(Text).max(2) });

function setup(routes: readonly AnyRoute[], signedIn = true) {
  // context は型の brand があるため、mock の戻り値にする
  const authenticateUser = vi.fn().mockResolvedValue(signedIn ? user : undefined);
  const authenticateSystem = vi.fn().mockResolvedValue(signedIn ? system : undefined);
  const clock = vi.fn(() => now);
  const onError = vi.fn<ServeOptions['onError']>();
  const app = createApp({
    routes,
    authenticator: { authenticateUser, authenticateSystem },
    clock,
    onError,
  });
  return { app, authenticateUser, clock, onError };
}

const json = (body: string, type = 'application/json; charset=utf-8') => ({
  method: 'POST',
  headers: { 'content-type': type },
  body,
});

const create = vi.fn();
const createPost = defineRoute({
  method: 'post',
  path: '/api/posts',
  access: { permission: 'bbs.use' },
  request: { json: PostInput },
  response: z.object({ title: z.string() }),
  status: 201,
  handler: (_ctx, input) => {
    create(input.json);
    return { title: input.json.title, secret: 'x' };
  },
});

const failing = (error: unknown) =>
  defineRoute({
    method: 'get',
    path: '/api/fail/:failId',
    access: 'public',
    request: { params: z.strictObject({ failId: Text }) },
    response: null,
    handler: () => {
      throw error;
    },
  });

async function errorBody(res: Response) {
  const body = (await res.json()) as {
    error: { code: string; requestId: string; fields?: unknown };
  };
  return body.error;
}

describe('route の実行', () => {
  it('検証した入力を渡し、応答は schema にない項目を落とす', async () => {
    const { app, clock, authenticateUser } = setup([createPost]);

    const res = await app.request('/api/posts', json('{"title":"a","tags":[]}'));

    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ title: 'a' });
    expect(clock).toHaveBeenCalledTimes(1);
    expect(authenticateUser).toHaveBeenCalledWith(expect.objectContaining({ context: { now } }));
  });

  it('認証できなければ、入力より先に 401', async () => {
    const res = await setup([createPost], false).app.request('/api/posts', json('{'));

    expect(res.status).toBe(401);
    expect((await errorBody(res)).code).toBe('unauthenticated');
  });

  it('権限がなければ 403', async () => {
    const route = defineRoute({
      method: 'post',
      path: '/api/users',
      access: { permission: 'user.manage' },
      response: null,
      handler: () => undefined,
    });

    const res = await setup([route]).app.request('/api/users', { method: 'POST' });

    expect(res.status).toBe(403);
  });

  it('system_admin は system の認証を使う', async () => {
    const route = defineRoute({
      method: 'delete',
      path: '/api/system/tenants',
      access: 'system_admin',
      response: null,
      handler: () => undefined,
    });
    const request = { method: 'DELETE' };

    expect((await setup([route]).app.request('/api/system/tenants', request)).status).toBe(204);
    expect((await setup([route], false).app.request('/api/system/tenants', request)).status).toBe(
      401,
    );
  });

  const invalid: [name: string, init: ReturnType<typeof json>, fields: unknown][] = [
    ['JSON でない', json('{'), [{ path: '', code: 'invalid' }]],
    ['Content-Type が違う', json('{}', 'text/plain'), [{ path: '', code: 'invalid' }]],
    [
      '値が誤り',
      json('{"title":"","tags":["a","b","c"]}'),
      [
        { path: 'title', code: 'required' },
        { path: 'tags', code: 'too_many' },
      ],
    ],
    ['未知の項目', json('{"title":"a","tags":[],"role":"admin"}'), [{ path: '', code: 'invalid' }]],
    [
      '__proto__',
      json('{"title":"a","tags":[],"__proto__":{"a":1}}'),
      [{ path: '', code: 'invalid' }],
    ],
  ];

  it.each(invalid)('%sは 400', async (_name, init, fields) => {
    create.mockClear();

    const res = await setup([createPost]).app.request('/api/posts', init);

    expect(res.status).toBe(400);
    expect(await errorBody(res)).toMatchObject({ code: 'invalid_request', fields });
    expect(create).not.toHaveBeenCalled();
  });

  it('fields は先頭の 100 件まで', async () => {
    const route = defineRoute({
      method: 'post',
      path: '/api/many',
      access: 'public',
      request: { json: z.strictObject({ a: z.array(z.boolean()).max(1000) }) },
      response: null,
      handler: () => undefined,
    });

    const res = await setup([route]).app.request(
      '/api/many',
      json(JSON.stringify({ a: Array.from({ length: 200 }, () => 1) })),
    );

    expect((await errorBody(res)).fields).toHaveLength(100);
  });

  it('1 MB を超える body は 413', async () => {
    const res = await setup([createPost]).app.request(
      '/api/posts',
      json(`{"title":"${'a'.repeat(1024 * 1024)}"}`),
    );

    expect(res.status).toBe(413);
  });

  it('query の同じ名前は配列にする', async () => {
    const route = defineRoute({
      method: 'get',
      path: '/api/posts',
      access: 'public',
      request: { query: z.strictObject({ tag: z.array(Text).max(3) }) },
      response: z.object({ tag: z.array(z.string()) }),
      handler: (_ctx, { query }) => query,
    });
    const { app } = setup([route]);

    expect(await (await app.request('/api/posts?tag=a&tag=b')).json()).toEqual({ tag: ['a', 'b'] });
    expect((await app.request('/api/posts?tag=a&tag=b&__proto__=1')).status).toBe(400);
  });

  it('query の配列の項目は、値が 1 つでも配列にする', async () => {
    const Query = z.strictObject({
      ids: z.array(Text).max(3),
      tags: z.array(Text).max(3).optional(),
      states: z.array(Text).max(3).default([]),
      name: Text.optional(),
      either: z.union([Text, z.array(Text).max(3)]).optional(),
    });
    const route = defineRoute({
      method: 'get',
      path: '/api/posts',
      access: 'public',
      request: { query: Query },
      response: Query,
      handler: (_ctx, { query }) => query,
    });
    const { app } = setup([route]);

    const res = await app.request('/api/posts?ids=a&tags=b&states=c&name=d&either=e');

    expect(await res.json()).toEqual({
      ids: ['a'],
      tags: ['b'],
      states: ['c'],
      name: 'd',
      either: 'e',
    });
    expect((await app.request('/api/posts?ids=a&name=b&name=c')).status).toBe(400);
  });

  it.each([
    ['固定が先', false],
    [':name が先', true],
  ])('固定の path を :name より優先する(定義は%s)', async (_name, reversed) => {
    const at = <P extends `/api/${string}`>(path: P, name: string) =>
      defineRoute({
        method: 'get',
        path,
        access: 'public',
        request: {
          params: z.strictObject(
            Object.fromEntries([...path.matchAll(/:(\w+)/g)].map((m) => [m[1] ?? '', Text])),
          ),
        },
        response: z.object({ name: z.string() }),
        handler: () => ({ name }),
      });
    const routes = [
      at('/api/x/search', 'search'),
      at('/api/x/:id', 'id'),
      at('/api/x/:id/edit', 'id-edit'),
      at('/api/x/search/:key', 'search-key'),
    ];
    const { app } = setup(reversed ? routes.toReversed() : routes);
    const get = async (path: string) => (await app.request(path)).json();

    expect(await get('/api/x/search')).toEqual({ name: 'search' });
    expect(await get('/api/x/1')).toEqual({ name: 'id' });
    expect(await get('/api/x/1/edit')).toEqual({ name: 'id-edit' });
    expect(await get('/api/x/search/edit')).toEqual({ name: 'search-key' });
  });

  it('応答が schema に合わなければ 500', async () => {
    const route = defineRoute({
      method: 'get',
      path: '/api/bad',
      access: 'public',
      response: z.object({ a: z.string().min(1) }),
      handler: () => ({ a: '' }),
    });
    const { app, onError } = setup([route]);

    const res = await app.request('/api/bad');

    expect(res.status).toBe(500);
    expect(onError).toHaveBeenCalledOnce();
  });

  const errors: [name: string, error: unknown, status: number, code: string, logged: boolean][] = [
    ['共通の code', new AppError('not_found'), 404, 'not_found', false],
    ['機能の code', new AppError('already_reserved'), 409, 'already_reserved', false],
    ['想定外の例外', new Error('secret'), 500, 'internal_error', true],
    ['Error でない値', 'secret', 500, 'internal_error', true],
    [
      '停止中のテナント',
      new Error('x', { cause: new TenantUnavailableError('suspended') }),
      401,
      'unauthenticated',
      false,
    ],
    [
      'schema が古いテナント',
      new TenantUnavailableError('schema_outdated'),
      503,
      'unavailable',
      true,
    ],
  ];

  it.each(errors)('%sを応答に変える', async (_name, error, status, code, logged) => {
    const { app, onError } = setup([failing(error)]);

    const res = await app.request('/api/fail/secret-id');
    const body = await errorBody(res);

    expect(res.status).toBe(status);
    expect(body).toEqual({ code, requestId: body.requestId });
    expect(onError.mock.calls).toEqual(
      logged
        ? [[error, { requestId: body.requestId, method: 'GET', path: '/api/fail/:failId' }]]
        : [],
    );
  });

  it('存在しない API は共通の形の 404', async () => {
    const res = await setup([]).app.request('/api/none');

    expect(res.status).toBe(404);
    expect((await errorBody(res)).code).toBe('not_found');
  });

  it('defineRoute を通らない route と、重複は登録できない', () => {
    expect(() => setup([{ ...createPost }])).toThrow(/defineRoute で定義していない/);
    const renamed = defineRoute({
      method: 'get',
      path: '/api/fail/:otherId',
      access: 'public',
      request: { params: z.strictObject({ otherId: Text }) },
      response: null,
      handler: () => undefined,
    });
    expect(() => setup([failing(null), renamed])).toThrow(/同じ method と path/);
  });
});

describe('describeError', () => {
  it('message を含めず、name と DB の code、テナントの理由だけを返す', () => {
    const cause = Object.assign(new Error('secret'), { code: '23505' });

    expect(describeError(new Error('secret', { cause }))).toEqual({
      name: 'Error',
      dbCode: '23505',
    });
    expect(describeError(new TenantUnavailableError('connection_failed'))).toEqual({
      name: 'TenantUnavailableError',
      reason: 'connection_failed',
    });
  });
});
