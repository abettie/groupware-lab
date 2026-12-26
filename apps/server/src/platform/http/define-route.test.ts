import { hc, type InferRequestType, type InferResponseType } from 'hono/client';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import type { PublicContext, SystemContext, UserContext } from '../tenant/index.ts';
import { defineRoute, isDefinedRoute, type AnyRoute, type ApiOf } from './define-route.ts';

const handler = () => undefined;
const base = { method: 'post', access: 'signed_in', response: null, handler } as const;

describe('defineRoute の検査', () => {
  const invalid: [name: string, define: () => unknown, message: RegExp][] = [
    ['/api/ で始まらない', () => defineRoute({ ...base, path: '/api/a/*' }), /path は/],
    [
      '/api/system/ の下の権限',
      () => defineRoute({ ...base, path: '/api/system/tenants' }),
      /system_admin か public/,
    ],
    [
      '/api/system/ の外の system_admin',
      () => defineRoute({ ...base, path: '/api/tenants', access: 'system_admin' }),
      /の下に置いて/,
    ],
    [
      'GET の json',
      () => defineRoute({ ...base, method: 'get', path: '/api/a', request: { json: z.string() } }),
      /GET/,
    ],
    [
      'null の status',
      () => defineRoute({ ...base, path: '/api/a', status: 201 }),
      /status は 204/,
    ],
    ['params がない', () => defineRoute({ ...base, path: '/api/a/:aId' }), /一致しません/],
    [
      'params の名前が違う',
      () =>
        defineRoute({
          ...base,
          path: '/api/a/:aId',
          request: { params: z.strictObject({ bId: z.uuid() }) },
        }),
      /一致しません/,
    ],
    [
      'query が object でない',
      () => defineRoute({ ...base, path: '/api/a', request: { query: z.string() } }),
      /query は/,
    ],
  ];

  it.each(invalid)('%sと throw する', (_name, define, message) => {
    expect(define).toThrow(message);
  });

  const loose: [name: string, schema: z.ZodType][] = [
    ['z.object', z.object({})],
    ['z.looseObject', z.looseObject({})],
    ['入れ子', z.strictObject({ a: z.object({}) })],
    ['配列', z.strictObject({ a: z.array(z.object({})) })],
    ['union', z.union([z.strictObject({}), z.object({})])],
    ['optional と pipe', z.strictObject({ a: z.string().pipe(z.any()).optional() })],
    ['any', z.strictObject({ a: z.any() })],
    ['unknown', z.unknown()],
    ['record', z.record(z.string(), z.string())],
    ['custom', z.custom()],
    ['preprocess', z.preprocess((value) => value, z.strictObject({}))],
    ['intersection', z.intersection(z.strictObject({}), z.strictObject({}))],
    ['catch', z.strictObject({}).catch({})],
    ['lazy', z.lazy(() => z.string())],
  ];

  it.each(loose)('%sの schema は throw する', (_name, json) => {
    expect(() => defineRoute({ ...base, path: '/api/a', request: { json } })).toThrow(
      /request の schema/,
    );
  });

  it('strict な schema の組み合わせは通す', () => {
    const json = z.strictObject({
      a: z.string().trim().min(1).optional(),
      b: z.array(z.uuid()).max(1).nullable(),
      c: z.discriminatedUnion('t', [z.strictObject({ t: z.literal('x') })]),
      d: z.string().transform(Number).pipe(z.int()),
      e: z.tuple([z.enum(['x']), z.boolean()]).default(['x', true]),
      f: z.iso.datetime().refine(() => true),
    });

    const route = defineRoute({ ...base, path: '/api/a', request: { json } });

    expect(isDefinedRoute(route)).toBe(true);
    expect(isDefinedRoute({ ...route })).toBe(false);
  });
});

const PostOutput = z.object({ id: z.uuid(), createdAt: z.date() });

const getPost = defineRoute({
  method: 'get',
  path: '/api/posts/:postId',
  access: { permission: 'bbs.use' },
  request: {
    params: z.strictObject({ postId: z.uuid() }),
    query: z.strictObject({ tag: z.array(z.string()).optional() }),
  },
  response: PostOutput,
  handler: (ctx, { params }) => {
    expectTypeOf(ctx).toEqualTypeOf<UserContext>();
    expectTypeOf(params).toEqualTypeOf<{ postId: string }>();
    return { id: params.postId, createdAt: ctx.now };
  },
});

const createPost = defineRoute({
  method: 'post',
  path: '/api/posts',
  access: 'signed_in',
  request: { json: z.strictObject({ title: z.string() }) },
  response: null,
  handler: (_ctx, { json }) => {
    expectTypeOf(json).toEqualTypeOf<{ title: string }>();
    return undefined;
  },
});

describe('defineRoute の型', () => {
  it('access で context の型が決まる', () => {
    defineRoute({
      ...base,
      path: '/api/a',
      access: 'public',
      handler: (ctx) => {
        expectTypeOf(ctx).toEqualTypeOf<PublicContext>();
        // @ts-expect-error 公開 API には ctx.user がない
        Object.is(null, ctx.user);
        // @ts-expect-error 公開 API には ctx.db がない
        Object.is(null, ctx.db);
        return undefined;
      },
    });
    defineRoute({
      ...base,
      path: '/api/system/a',
      access: 'system_admin',
      handler: (ctx) => {
        expectTypeOf(ctx).toEqualTypeOf<SystemContext>();
        return undefined;
      },
    });
    defineRoute({
      ...base,
      path: '/api/b',
      access: 'public',
      // @ts-expect-error 公開 API の handler は、UserContext を受け取れない
      handler: (ctx: UserContext) => {
        expectTypeOf(ctx).toBeObject();
        return undefined;
      },
    });
  });

  it('access の省略と、誤った権限名は型の error', () => {
    // @ts-expect-error access は必須で、省略できない
    const omitted = () => defineRoute({ method: 'post', path: '/api/a', response: null, handler });
    // @ts-expect-error 存在しない権限名は指定できない
    const unknown = () => defineRoute({ ...base, path: '/api/a', access: { permission: 'x.use' } });

    expect([omitted, unknown]).toHaveLength(2);
  });

  it('method、path、access は literal の型のまま', () => {
    expectTypeOf(getPost.method).toEqualTypeOf<'get'>();
    expectTypeOf(getPost.path).toEqualTypeOf<'/api/posts/:postId'>();
    expectTypeOf(getPost.access).toEqualTypeOf<{ readonly permission: 'bbs.use' }>();
    expectTypeOf(getPost).toExtend<AnyRoute>();
    expect([getPost, createPost].every(isDefinedRoute)).toBe(true);
  });

  it('hc の client に入力と応答の型が届く', () => {
    type Routes = readonly [typeof getPost, typeof createPost];
    const client = hc<ApiOf<Routes>>('http://localhost');
    type Get = (typeof client.api.posts)[':postId']['$get'];
    type Post = typeof client.api.posts.$post;

    expectTypeOf<InferRequestType<Get>>().toEqualTypeOf<{
      param: { postId: string };
      query: { tag?: string[] | undefined };
    }>();
    expectTypeOf<InferRequestType<Post>>().toEqualTypeOf<{ json: { title: string } }>();
    expectTypeOf<InferResponseType<Get>>().toEqualTypeOf<{
      id: string;
      createdAt: string;
    }>();
    // @ts-expect-error 型のない入力は送れない
    const wrong = () => client.api.posts.$post({ json: { title: 1 } });
    expect(wrong).toBeTypeOf('function');
  });
});
