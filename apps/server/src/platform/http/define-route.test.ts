import { hc, type InferRequestType, type InferResponseType } from 'hono/client';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import { FileName } from '@groupware-lab/contract/common/file';
import { HttpUrl, nullIfEmpty } from '@groupware-lab/contract/common/text';
import { DateString, InstantString, MonthString } from '@groupware-lab/contract/common/datetime';
import type { PublicContext, SystemContext, UserContext } from '../tenant/index.ts';
import { defineRoute, isDefinedRoute, type AnyRoute, type ApiOf } from './define-route.ts';

const handler = () => undefined;
const base = {
  method: 'post',
  access: 'signed_in',
  response: null,
  audit: 'none',
  handler,
} as const;

describe('defineRoute の検査', () => {
  const withAccess = (access: unknown) => () =>
    defineRoute({ ...base, path: '/api/a', access: access as 'signed_in' });
  const accessError = /access は/;
  const invalid: [name: string, define: () => unknown, message: RegExp][] = [
    ['access がない', withAccess(undefined), accessError],
    ['access が null', withAccess(null), accessError],
    ['access が知らない文字列', withAccess('admin'), accessError],
    ['access が空の object', withAccess({}), accessError],
    [
      'access に余分な key',
      withAccess({ permission: 'user.manage', or: 'signed_in' }),
      accessError,
    ],
    ['access が知らない権限名', withAccess({ permission: 'user.delete' }), accessError],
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
      () =>
        defineRoute({
          ...base,
          method: 'get',
          path: '/api/a',
          request: { json: z.string().max(1) },
        }),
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
    ['template_literal', z.strictObject({ a: z.templateLiteral(['a', z.string()]) })],
    ['上限のない配列', z.strictObject({ a: z.array(z.uuid()) })],
    ['rest が上限のない tuple', z.strictObject({ a: z.tuple([z.boolean()], z.boolean()) })],
  ];

  it.each(loose)('%sの schema は throw する', (_name, json) => {
    expect(() => defineRoute({ ...base, path: '/api/a', request: { json } })).toThrow(
      /request の schema/,
    );
  });

  const unbounded: [name: string, schema: z.ZodType][] = [
    ['string', z.string()],
    ['email', z.email()],
    ['配列の要素', z.array(z.string()).max(1)],
    ['min だけ', z.string().min(1)],
    ['precision のない datetime', z.iso.datetime()],
    ['変換して数にする', z.string().transform(Number).pipe(z.int())],
    ['union の片方', z.union([z.string().max(1), z.string()])],
  ];

  it.each(unbounded)('長さの上限がない %s は throw する', (_name, a) => {
    const json = z.strictObject({ a });

    expect(() => defineRoute({ ...base, path: '/api/a', request: { json } })).toThrow(/長さの上限/);
  });

  const limited = z.string().max(9, { abort: true });
  const lateLimit: [name: string, schema: z.ZodType][] = [
    ['上限なし', z.string().normalize('NFC')],
    ['後ろだけの上限', z.string().normalize('NFC').max(9, { abort: true })],
    ['abort のない前の上限', z.string().max(9).normalize('NFC')],
    ['nullable の中', z.string().normalize('NFD').max(9).nullable()],
    ['配列の中', z.array(z.string().normalize('NFKC').max(9)).max(1)],
    ['z.url()', z.url().max(9, { abort: true })],
    ['後ろだけの上限と URL の検査', z.string().max(9).check(z.url())],
  ];

  it.each(lateLimit)('正規化や URL の検査の前に上限がない(%s)と throw する', (_name, a) => {
    const json = z.strictObject({ a });

    expect(() => defineRoute({ ...base, path: '/api/a', request: { json } })).toThrow(
      /正規化や URL の検査の前に、長さの上限/,
    );
  });

  it('正規化の前に上限があるか、正規化しない文字列は通る', () => {
    const json = z.strictObject({
      a: limited.normalize('NFC'),
      b: z.string().length(9, { abort: true }).normalize('NFC'),
      c: z.string().trim().toLowerCase().max(9),
      name: FileName,
      url: HttpUrl,
      optional: nullIfEmpty(HttpUrl),
    });

    expect(() => defineRoute({ ...base, path: '/api/a', request: { json } })).not.toThrow();
  });

  it('contract の部品は通る', () => {
    const json = z.strictObject({
      url: HttpUrl,
      optional: nullIfEmpty(HttpUrl),
      at: InstantString,
      date: DateString,
      month: MonthString.max(7),
      seconds: z.iso.datetime({ precision: 0 }),
      capped: z.iso.datetime().max(40),
      code: z.string().length(3),
    });

    expect(() => defineRoute({ ...base, path: '/api/a', request: { json } })).not.toThrow();
  });

  const passing: [name: string, schema: z.ZodType][] = [
    ['any', z.object({ a: z.any() })],
    ['unknown', z.array(z.unknown())],
    ['looseObject', z.looseObject({})],
    ['catchall', z.object({}).catchall(z.string())],
    ['record の値', z.record(z.string(), z.unknown())],
    ['union の中', z.union([z.string(), z.object({ a: z.any() })])],
    ['pipe の後', z.string().pipe(z.any())],
    ['custom', z.custom()],
  ];

  it.each(passing)('応答の %s は throw する', (_name, response) => {
    expect(() => defineRoute({ ...base, path: '/api/a', response })).toThrow(/response の schema/);
  });

  it('応答の object、strictObject、record は通す', () => {
    const response = z.object({
      a: z.strictObject({ b: z.string() }),
      c: z.record(z.string(), z.number()),
      d: z.date().transform((value) => value.toISOString()),
    });

    const handler = () => ({ a: { b: '' }, c: {}, d: new Date(0) });

    expect(() => defineRoute({ ...base, path: '/api/a', response, handler })).not.toThrow();
  });

  it('strict な schema の組み合わせは通す', () => {
    const json = z.strictObject({
      a: z.string().trim().min(1).max(9).optional(),
      b: z.array(z.uuid()).max(1).nullable(),
      c: z.discriminatedUnion('t', [z.strictObject({ t: z.literal('x') })]),
      d: z.string().max(9).transform(Number).pipe(z.int()),
      e: z.tuple([z.enum(['x']), z.boolean()]).default(['x', true]),
      f: z.iso.datetime({ precision: 3 }).refine(() => true),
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
    query: z.strictObject({ tag: z.array(z.string().max(9)).max(9).optional() }),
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
  audit: 'none',
  path: '/api/posts',
  access: 'signed_in',
  request: { json: z.strictObject({ title: z.string().max(9) }) },
  response: null,
  handler: (_ctx, { json }) => {
    expectTypeOf(json).toEqualTypeOf<{ title: string }>();
    return undefined;
  },
});

describe('defineRoute の audit', () => {
  it('GET 以外は、型でも起動時にも audit が必須', () => {
    const omitted = () =>
      // @ts-expect-error GET 以外は audit を省けない
      defineRoute({ method: 'post', access: 'signed_in', path: '/api/a', response: null, handler });

    expect(omitted).toThrow(/audit を指定/);
  });

  it('GET は省略でき、none になる', () => {
    const route = defineRoute({
      method: 'get',
      path: '/api/a',
      access: 'signed_in',
      response: null,
      handler,
    });

    expect(route.audit).toBe('none');
  });

  it('一覧にない操作は型の error で、起動時にも拒否する', () => {
    // @ts-expect-error 一覧にない操作は指定できない
    const unknown = () => defineRoute({ ...base, path: '/api/a', audit: ['a.b'] });
    // @ts-expect-error 空の配列は指定できません
    const empty = () => defineRoute({ ...base, path: '/api/a', audit: [] });

    expect(unknown).toThrow(/一覧にある操作/);
    expect(empty).toThrow(/操作がありません/);
  });

  it('path ごとに、tenant と共通の一覧に限る', () => {
    const system = { ...base, access: 'system_admin', path: '/api/system/a' } as const;

    expect(() => defineRoute({ ...system, audit: ['tenant.suspended'] })).not.toThrow();
    expect(() => defineRoute({ ...system, audit: ['user.role_changed'] })).toThrow(/一覧/);
    expect(() => defineRoute({ ...base, path: '/api/a', audit: ['tenant.resumed'] })).toThrow(
      /一覧/,
    );
  });

  it('when は条件の説明が必要', () => {
    const audit = { when: '', actions: ['user.role_changed'] } as const;

    expect(() => defineRoute({ ...base, path: '/api/a', audit })).toThrow(/条件/);
  });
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
    const omitted = () =>
      // @ts-expect-error access は必須で、省略できない
      defineRoute({ method: 'post', path: '/api/a', response: null, audit: 'none', handler });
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
