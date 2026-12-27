import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { TenantUnavailableError } from '../tenant/index.ts';
import { createApp } from './app.ts';
import { defineRoute, type AnyRoute } from './define-route.ts';
import { createLogger } from '../log/index.ts';
import { AppError, convertViolation } from './error.ts';
import type { Authenticator, ServeOptions } from './serve-routes.ts';

// context の値の組の検査は、本物の context が必要なので test/db/context.test.ts で確かめる
vi.mock('../tenant/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assertContext: () => {},
  assertSystemContext: () => {},
}));

const appOrigin = 'http://app.example';
const now = new Date('2026-01-01T00:00:00.000Z');
const user = { user: { permissions: new Set(['bbs.use']) } };
const system = { systemAdmin: { id: 'a' } };

const Text = z.string().max(100);
const PostInput = z.strictObject({ title: Text.min(1), tags: z.array(Text).max(2) });

function setup(routes: readonly AnyRoute[], signedIn = true, options: Partial<ServeOptions> = {}) {
  // context は型の brand があるため、mock の戻り値にする
  const as = (identity: object) =>
    vi
      .fn()
      .mockImplementation(({ context }: { context: object }) =>
        Promise.resolve(signedIn ? { ...context, ...identity } : undefined),
      );
  const authenticateUser = as(user);
  const authenticateSystem = as(system);
  const clock = vi.fn(() => now);
  const lines: string[] = [];
  const log = createLogger({
    service: 'test',
    destination: { write: (line: string) => void lines.push(line) },
  });
  const logged = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  const authenticator: Authenticator = { authenticateUser, authenticateSystem };
  const app = createApp({
    routes,
    authenticator,
    clock,
    log,
    appOrigin,
    trustedProxyHops: 0,
    ...options,
  });
  return { app, authenticateUser, clock, lines, logged };
}

const json = (body: string, type = 'application/json; charset=utf-8') => ({
  method: 'POST',
  headers: { 'content-type': type, origin: appOrigin },
  body,
});

const create = vi.fn();
const createPost = defineRoute({
  method: 'post',
  audit: 'none',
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
    expect(authenticateUser).toHaveBeenCalledWith(
      expect.objectContaining({ context: expect.objectContaining({ now }) as object }),
    );
  });

  it('認証できなければ、入力より先に 401', async () => {
    const res = await setup([createPost], false).app.request('/api/posts', json('{'));

    expect(res.status).toBe(401);
    expect((await errorBody(res)).code).toBe('unauthenticated');
  });

  it('権限がなければ 403', async () => {
    const route = defineRoute({
      method: 'post',
      audit: 'none',
      path: '/api/users',
      access: { permission: 'user.manage' },
      response: null,
      handler: () => undefined,
    });

    const res = await setup([route]).app.request('/api/users', {
      method: 'POST',
      headers: { origin: appOrigin },
    });

    expect(res.status).toBe(403);
  });

  it('system_admin は system の認証を使う', async () => {
    const route = defineRoute({
      method: 'delete',
      audit: 'none',
      path: '/api/system/tenants',
      access: 'system_admin',
      response: null,
      handler: () => undefined,
    });
    const request = { method: 'DELETE', headers: { origin: appOrigin } };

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
      audit: 'none',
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

  it('query の項目は 100 個まで受け付け、順を保つ', async () => {
    const route = defineRoute({
      method: 'get',
      path: '/api/posts',
      access: 'public',
      request: { query: z.strictObject({ tag: z.array(Text).max(200), name: Text }) },
      response: z.object({ tag: z.array(z.string()), name: z.string() }),
      handler: (_ctx, { query }) => query,
    });
    const { app } = setup([route]);
    const tags = Array.from({ length: 99 }, (_, i) => String(i));
    const url = `/api/posts?name=a&${tags.map((tag) => `tag=${tag}`).join('&')}`;

    expect(await (await app.request(url)).json()).toEqual({ tag: tags, name: 'a' });
    const res = await app.request(`${url}&tag=99`);
    expect(res.status).toBe(400);
    expect((await errorBody(res)).fields).toEqual([{ path: '', code: 'too_many' }]);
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
    const { app, logged } = setup([route]);

    const res = await app.request('/api/bad');

    expect(res.status).toBe(500);
    expect(logged()).toMatchObject([{ level: 'error', event: 'request_failed' }]);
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
    const { app, logged: entries } = setup([failing(error)]);

    const res = await app.request('/api/fail/secret-id');
    const body = await errorBody(res);

    expect(res.status).toBe(status);
    expect(body).toEqual({ code, requestId: body.requestId });
    expect(entries()).toMatchObject([
      {
        level: logged ? 'error' : 'info',
        event: logged ? 'request_failed' : 'request_completed',
        requestId: body.requestId,
        method: 'GET',
        path: '/api/fail/:failId',
        status,
        code,
      },
    ]);
  });

  it.each([
    ['user', 'signed_in', '/api/reused'],
    ['system', 'system_admin', '/api/system/reused'],
  ] as const)('%s の認証が、別の request の context を返すと 500', async (_name, access, path) => {
    const handler = vi.fn(() => undefined);
    const route = defineRoute({ method: 'get', path, access, response: null, handler });
    const identity = access === 'signed_in' ? user : system;
    const request = { id: 'previous', ipAddress: null };

    for (const stale of [{ request }, { now: new Date(now) }]) {
      const reuse = ({ context }: { context: object }) =>
        Promise.resolve({ ...context, ...identity, ...stale });
      const authenticator = {
        authenticateUser: vi.fn().mockImplementation(reuse),
        authenticateSystem: vi.fn().mockImplementation(reuse),
      };
      const res = await setup([route], true, { authenticator }).app.request(path);

      expect(res.status).toBe(500);
    }
    expect(handler).not.toHaveBeenCalled();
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

describe('log', () => {
  const route = defineRoute({
    method: 'get',
    path: '/api/posts/:postId',
    access: 'signed_in',
    request: { params: z.strictObject({ postId: Text }) },
    response: null,
    handler: () => undefined,
  });

  it('成功は 1 回だけ、定義の path で出し、実際の path と query は出さない', async () => {
    const { app, lines, logged } = setup([route]);

    await app.request('/api/posts/private-id?q=private-query');

    expect(logged()).toMatchObject([
      { level: 'info', event: 'request_completed', path: '/api/posts/:postId', status: 204 },
    ]);
    expect(logged()[0]).toHaveProperty('durationMs');
    expect(logged()[0]).not.toHaveProperty('code');
    expect(lines.join()).not.toContain('private');
  });

  it('health の成功は出さない', async () => {
    const { app, logged } = setup([]);

    expect((await app.request('/api/health')).status).toBe(200);
    expect(logged()).toEqual([]);
  });

  it('request ごとに違う ID を、server が作る', async () => {
    const { app, logged } = setup([route]);
    const headers = { 'x-request-id': 'from-client' };

    await app.request('/api/posts/a', { headers });
    await app.request('/api/posts/a', { headers });

    const ids = logged().map((line) => line['requestId']);
    expect(new Set(ids).size).toBe(2);
    expect(ids).not.toContain('from-client');
  });

  const probeAddress = async (trustedProxyHops: number, forwarded: string | null) => {
    let ipAddress: string | null | undefined;
    const probe = defineRoute({
      method: 'get',
      path: '/api/ip',
      access: 'public',
      response: null,
      handler: (ctx) => {
        ipAddress = ctx.request.ipAddress;
        return undefined;
      },
    });
    const headers: Record<string, string> =
      forwarded === null ? {} : { 'x-forwarded-for': forwarded };

    await setup([probe], true, { trustedProxyHops }).app.request('/api/ip', { headers });

    return ipAddress;
  };

  it.each([
    ['192.0.2.1', '192.0.2.1'],
    ['2001:db8::1', '2001:db8::1'],
    ['::ffff:192.0.2.1', '192.0.2.1'],
    ['fe80::1%eth0', null],
    ['192.0.2.9, 192.0.2.1', '192.0.2.1'],
    ['192.0.2.1, private', null],
    ['', null],
    [null, null],
  ])('proxy が 1 段なら、X-Forwarded-For の %j は %j になる', async (value, expected) => {
    expect(await probeAddress(1, value)).toBe(expected);
  });

  it.each([
    ['198.51.100.1, 192.0.2.1', '198.51.100.1'],
    ['203.0.113.1, 203.0.113.2, 198.51.100.1, 192.0.2.1', '198.51.100.1'],
    ['unknown, 198.51.100.1, 192.0.2.1', '198.51.100.1'],
    // 数が足りなければ、左端を使わない
    ['192.0.2.1', null],
    [null, null],
  ])('proxy が 2 段なら、%j は %j になる', async (value, expected) => {
    expect(await probeAddress(2, value)).toBe(expected);
  });

  it('proxy がなければ、X-Forwarded-For を使わない', async () => {
    expect(await probeAddress(0, '192.0.2.1')).toBeNull();
  });
});

describe('Origin', () => {
  const route = defineRoute({
    method: 'post',
    audit: 'none',
    path: '/api/open',
    access: 'public',
    response: null,
    handler: () => undefined,
  });

  it.each([
    ['ない', {}],
    ['違う', { origin: 'http://evil.example' }],
    ['null', { origin: 'null' }],
    ['後ろが違う', { origin: `${appOrigin}.evil.example` }],
    ['大文字', { origin: appOrigin.toUpperCase() }],
    ['Host などが合っている', { host: 'app.example', 'x-forwarded-host': 'app.example' }],
  ])('%s と、認証より前に 403', async (_name, headers: Record<string, string>) => {
    const { app, authenticateUser } = setup([createPost, route]);

    for (const path of ['/api/posts', '/api/open', '/api/none']) {
      const res = await app.request(path, { method: 'POST', headers });

      expect(res.status).toBe(403);
      expect((await errorBody(res)).code).toBe('origin_mismatch');
    }
    expect(authenticateUser).not.toHaveBeenCalled();
  });

  it('GET と HEAD は確かめない', async () => {
    const { app } = setup([]);

    for (const method of ['GET', 'HEAD']) {
      expect((await app.request('/api/health', { method })).status).toBe(200);
    }
  });

  it('公開の API の body は 16 KiB まで', async () => {
    const echo = defineRoute({
      method: 'post',
      audit: 'none',
      path: '/api/echo',
      access: 'public',
      request: { json: z.strictObject({ title: z.string().max(100_000) }) },
      response: null,
      handler: () => undefined,
    });
    const { app } = setup([echo]);
    const body = (bytes: number) => json(JSON.stringify({ title: 'a'.repeat(bytes - 12) }));

    expect((await app.request('/api/echo', body(16 * 1024))).status).toBe(204);
    expect((await app.request('/api/echo', body(16 * 1024 + 1))).status).toBe(413);
  });

  it('smallBody の API の body は 16 KiB まで', async () => {
    const echo = defineRoute({
      method: 'post',
      audit: 'none',
      path: '/api/echo',
      access: 'signed_in',
      smallBody: true,
      request: { json: z.strictObject({ title: z.string().max(100_000) }) },
      response: null,
      handler: () => undefined,
    });
    const { app } = setup([echo]);
    const body = (bytes: number) => json(JSON.stringify({ title: 'a'.repeat(bytes - 12) }));

    expect((await app.request('/api/echo', body(16 * 1024))).status).toBe(204);
    expect((await app.request('/api/echo', body(16 * 1024 + 1))).status).toBe(413);
  });
});

describe('AppError', () => {
  it.each(['Bad', 'duplicate key value: a', '', 'a'.repeat(65), '1a'])(
    'code にできない %j は throw し、message に値を入れない',
    (code) => {
      expect(() => new AppError(code)).toThrow(/^AppError の code の形式が違います$/);
    },
  );

  it('retryAfterSeconds は Retry-After にする', async () => {
    const error = new AppError('rate_limited', { retryAfterSeconds: 30 });
    const res = await setup([failing(error)]).app.request('/api/fail/a');

    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('30');
  });
});

describe('convertViolation', () => {
  const codes = { posts_title_uq: 'title_taken' };
  const violation = (code: string, constraint: string) =>
    new Error('query', { cause: Object.assign(new Error('db'), { code, constraint }) });
  const run = (error: Error) => convertViolation(codes, () => Promise.reject(error));

  it('対応表にある制約の違反は、code にする', async () => {
    const error = violation('23505', 'posts_title_uq');

    await expect(run(error)).rejects.toMatchObject({
      name: 'AppError',
      code: 'title_taken',
      status: 409,
      cause: error,
    });
  });

  it.each([
    violation('23505', 'other_uq'),
    violation('23505', 'constructor'),
    violation('42501', 'posts_title_uq'),
  ])('ほかは、元の error のまま投げる', async (error) => {
    await expect(run(error)).rejects.toBe(error);
  });

  it('成功した値は返す', async () => {
    await expect(convertViolation(codes, () => Promise.resolve(1))).resolves.toBe(1);
  });
});

describe('応答と log に内容を出さない', () => {
  const secret = 'S3cretValue';
  const throwing = (key: string) =>
    Object.defineProperty(new Error('x'), key, {
      get() {
        throw new Error(secret);
      },
    });
  const revoked = () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  };

  const values: [name: string, value: () => unknown][] = [
    [
      'SQL などを含む message',
      () => new Error(`SELECT ${secret} password=${secret}\n    at ${secret}`),
    ],
    ['cause', () => new Error('x', { cause: new Error(secret) })],
    ['Error でない値', () => ({ password: secret })],
    ['name', () => Object.assign(new Error('x'), { name: `${secret} name` })],
    ['throw する cause', () => throwing('cause')],
    ['throw する stack', () => throwing('stack')],
    ['throw する message', () => throwing('message')],
    ['throw する code', () => throwing('code')],
    ['取り消した proxy', revoked],
    [
      'すべてが throw する proxy',
      () =>
        new Proxy(new Error(secret), {
          get() {
            throw new Error(secret);
          },
          getPrototypeOf() {
            throw new Error(secret);
          },
        }),
    ],
  ];

  it.each(values)('%s', async (_name, value) => {
    const { app, lines, logged } = setup([failing(value())]);

    const res = await app.request('/api/fail/a');
    const body = await errorBody(res);

    expect(res.status).toBe(500);
    expect(body).toEqual({ code: 'internal_error', requestId: body.requestId });
    expect(JSON.stringify([...res.headers])).not.toContain(secret);
    expect(logged()).toMatchObject([{ event: 'request_failed', requestId: body.requestId }]);
    expect(lines.join()).not.toContain(secret);
  });
});
