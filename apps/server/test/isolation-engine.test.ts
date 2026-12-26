// 分離テストの engine が、誤った実装と case の書き忘れを見つけることを確かめる
import { randomBytes } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineRoute, type AnyRoute } from '../src/platform/http/define-route.ts';
import { AppError } from '../src/platform/http/index.ts';
import type { TenantDb } from '../src/platform/db/index.ts';
import type { UserContext } from '../src/platform/tenant/index.ts';
import { createTestTenants } from './support/cluster.ts';
import { checkIsolation, defineIsolationCases, type IsolationCases } from './support/isolation.ts';

let cluster: Awaited<ReturnType<typeof createTestTenants>>;
/** 誤った実装が使う、別のテナントの DB */
let otherDb: TenantDb;

beforeAll(async () => {
  cluster = await createTestTenants(2);
  for (const { ops, appUser } of cluster.tenants) {
    await ops.query(
      `CREATE TABLE sample_members (id uuid PRIMARY KEY DEFAULT uuidv7());
       CREATE TABLE sample_posts (id uuid PRIMARY KEY DEFAULT uuidv7(), title text NOT NULL,
         member_ids uuid[] NOT NULL DEFAULT '{}');
       GRANT SELECT, INSERT, UPDATE ON sample_members, sample_posts TO ${pg.escapeIdentifier(appUser)}`,
    );
  }
  const [, other] = cluster.tenants;
  if (!other) throw new Error('テナントが 2 件必要です');
  otherDb = (await other.open()).db;
});

afterAll(async () => {
  await cluster.close();
});

interface Post extends Record<string, unknown> {
  id: string;
  title: string;
}

async function rows(db: TenantDb, query: SQL): Promise<Post[]> {
  return (await db.execute<Post>(query)).rows;
}

const PostOutput = z.object({ id: z.string(), title: z.string() });
const params = z.strictObject({ postId: z.uuid() });

const find = (db: TenantDb, id: string) =>
  rows(db, sql`SELECT id, title FROM sample_posts WHERE id = ${id}`);

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new AppError('not_found');
  return value;
}

function getRoute(handler: (ctx: UserContext, id: string) => Promise<z.input<typeof PostOutput>>) {
  return defineRoute({
    method: 'get',
    path: '/api/posts/:postId',
    access: 'signed_in',
    request: { params },
    response: PostOutput,
    handler: (ctx, input) => handler(ctx, input.params.postId),
  });
}

const getPost = getRoute(async (ctx, id) => required((await find(ctx.db, id))[0]));

function listRoute(handler: (ctx: UserContext) => Promise<Post[]>) {
  return defineRoute({
    method: 'get',
    path: '/api/posts',
    access: 'signed_in',
    response: z.object({ items: z.array(PostOutput) }),
    handler: async (ctx) => ({ items: await handler(ctx) }),
  });
}

const allPosts = sql`SELECT id, title FROM sample_posts`;
const listPosts = listRoute((ctx) => rows(ctx.db, allPosts));

const updateRequest = { params, json: z.strictObject({ title: z.string().max(100) }) };
const rename = (db: TenantDb, id: string, title: string) =>
  rows(db, sql`UPDATE sample_posts SET title = ${title} WHERE id = ${id} RETURNING id, title`);

function updateRoute(handler: (ctx: UserContext, id: string, title: string) => Promise<Post>) {
  return defineRoute({
    method: 'patch',
    audit: 'none',
    path: '/api/posts/:postId',
    access: 'signed_in',
    request: updateRequest,
    response: PostOutput,
    handler: (ctx, input) => handler(ctx, input.params.postId, input.json.title),
  });
}

const updatePost = updateRoute(async (ctx, id, title) =>
  required((await rename(ctx.db, id, title))[0]),
);

function createRoute(verifyMembers: boolean) {
  return defineRoute({
    method: 'post',
    audit: 'none',
    path: '/api/posts',
    access: 'signed_in',
    request: {
      json: z.strictObject({ title: z.string().max(100), memberIds: z.array(z.uuid()).max(10) }),
    },
    response: PostOutput,
    status: 201,
    handler: async (ctx, { json }) => {
      const members = sql`ARRAY[${sql.join(
        json.memberIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]::uuid[]`;
      const value = json.memberIds.length > 0 ? members : sql`'{}'::uuid[]`;
      if (verifyMembers) {
        const found = await rows(
          ctx.db,
          sql`SELECT id FROM sample_members WHERE id = ANY(${value})`,
        );
        if (found.length !== json.memberIds.length) throw new AppError('not_found');
      }
      const [post] = await rows(
        ctx.db,
        sql`INSERT INTO sample_posts (title, member_ids) VALUES (${json.title}, ${value})
            RETURNING id, title`,
      );
      return required(post);
    },
  });
}

const createPost = createRoute(true);

async function setup(ctx: UserContext) {
  const title = `title-${randomBytes(8).toString('hex')}`;
  const [post] = await rows(
    ctx.db,
    sql`INSERT INTO sample_posts (title) VALUES (${title}) RETURNING id, title`,
  );
  const [member] = await rows(ctx.db, sql`INSERT INTO sample_members DEFAULT VALUES RETURNING id`);
  return { postId: required(post).id, title, memberId: required(member).id };
}

const getCases = (route: typeof getPost) =>
  defineIsolationCases({
    setup,
    cases: [{ route, request: (d) => ({ params: { postId: d.postId } }) }],
  });
const listCases = (route: typeof listPosts) =>
  defineIsolationCases({ setup, cases: [{ route, request: () => ({}) }] });
const updateCases = (route: typeof updatePost) =>
  defineIsolationCases({
    setup,
    cases: [
      {
        route,
        request: (d) => ({ params: { postId: d.postId }, json: { title: 'renamed' } }),
      },
    ],
  });
const createCases = (route: typeof createPost, members = true) =>
  defineIsolationCases({
    setup,
    cases: [
      {
        route,
        request: (d) => ({
          json: { title: 'created', memberIds: members ? [d.memberId] : [] },
        }),
      },
    ],
  });

/** 実装の誤り。module に残した値は、次の request でも使われる */
function moduleDbRoute() {
  let db: TenantDb | undefined;
  return getRoute(async (ctx, id) => required((await find((db ??= ctx.db), id))[0]));
}

function cachedListRoute() {
  let cache: Post[] | undefined;
  return listRoute(async (ctx) => (cache ??= await rows(ctx.db, allPosts)));
}

function cachedByIdRoute() {
  const cache = new Map<string, Post>();
  return getRoute(async (ctx, id) => {
    const post = cache.get(id) ?? required((await find(ctx.db, id))[0]);
    cache.set(id, post);
    return post;
  });
}

/** 正常な request の後は、見つからない ID で 500 になる */
function failsAfterSuccessRoute() {
  let succeeded = false;
  return getRoute(async (ctx, id) => {
    const [post] = await find(ctx.db, id);
    if (!post && succeeded) throw new Error('想定外');
    succeeded = true;
    return required(post);
  });
}

/** 閉じた投稿は、もう一度閉じられない。対象の状態を、担当者の存在より先に確かめる */
function closeRoute() {
  return defineRoute({
    method: 'post',
    audit: 'none',
    path: '/api/posts/:postId/close',
    access: 'signed_in',
    request: { params, json: z.strictObject({ memberId: z.uuid() }) },
    response: PostOutput,
    handler: async (ctx, input) => {
      const post = required((await find(ctx.db, input.params.postId))[0]);
      if (post.title === 'closed') throw new AppError('invalid_state');
      const members = await rows(
        ctx.db,
        sql`SELECT id FROM sample_members WHERE id = ${input.json.memberId}`,
      );
      required(members[0]);
      return required((await rename(ctx.db, post.id, 'closed'))[0]);
    },
  });
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

/** request の context を module に置き、待った後で使う */
function heldListRoute() {
  let held: UserContext | undefined;
  return listRoute(async (ctx) => {
    held = ctx;
    await tick();
    return rows(held.db, allPosts);
  });
}

function heldCreateRoute() {
  let held: UserContext | undefined;
  return defineRoute({
    method: 'post',
    audit: 'none',
    path: '/api/posts',
    access: 'signed_in',
    request: { json: z.strictObject({ title: z.string().max(100) }) },
    response: PostOutput,
    handler: async (ctx, { json }) => {
      held = ctx;
      await tick();
      const insert = sql`INSERT INTO sample_posts (title) VALUES (${json.title}) RETURNING id, title`;
      return required((await rows(held.db, insert))[0]);
    },
  });
}

/** kind が file のときだけ、別のテナントも探す */
function unionRoute() {
  const id = z.uuid();
  return defineRoute({
    method: 'post',
    audit: 'none',
    path: '/api/open',
    access: 'signed_in',
    request: {
      json: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('post'), id }),
        z.strictObject({ kind: z.literal('file'), id }),
      ]),
    },
    response: PostOutput,
    handler: async (ctx, { json }) => {
      const [post] = await find(ctx.db, json.id);
      const fallback = json.kind === 'file' ? (await find(otherDb, json.id))[0] : undefined;
      return required(post ?? fallback);
    },
  });
}

const unionCases = (route: ReturnType<typeof unionRoute>, kinds: ('post' | 'file')[]) =>
  defineIsolationCases({
    setup,
    cases: kinds.map((kind) => ({
      route,
      request: (d: Awaited<ReturnType<typeof setup>>) => ({ json: { kind, id: d.postId } }),
    })),
  });

const check = (routes: readonly AnyRoute[], definitions: IsolationCases[], exempt = {}) =>
  checkIsolation({ routes, definitions, exempt }, () => Promise.resolve(cluster));

describe('分離テストの engine', () => {
  it('正しい実装は通る', async () => {
    const failures = await check(
      [getPost, listPosts, updatePost, createPost],
      [getCases(getPost), listCases(listPosts), updateCases(updatePost), createCases(createPost)],
    );

    expect(failures).toEqual([]);
  });

  const broken: [name: string, run: () => Promise<string[]>, expected: RegExp][] = [
    [
      '別のテナントの接続を使う',
      () => {
        const route = getRoute(async (ctx, id) =>
          required((await find(ctx.db, id))[0] ?? (await find(otherDb, id))[0]),
        );
        return check([route], [getCases(route)]);
      },
      /404 か 400 のはずが 200/,
    ],
    [
      '404 でなく 200 で空を返す',
      () => {
        const route = getRoute(
          async (ctx, id) => (await find(ctx.db, id))[0] ?? { id: '', title: '' },
        );
        return check([route], [getCases(route)]);
      },
      /404 か 400 のはずが 200/,
    ],
    [
      '403 を返す',
      () => {
        const route = getRoute(async (ctx, id) => {
          const [post] = await find(ctx.db, id);
          if (!post) throw new AppError('forbidden');
          return post;
        });
        return check([route], [getCases(route)]);
      },
      /404 か 400 のはずが 403/,
    ],
    [
      '404 を返すが、別のテナントを更新する',
      () => {
        const route = updateRoute(async (ctx, id, title) => {
          const [post] = await rename(ctx.db, id, title);
          if (!post) await rename(otherDb, id, title);
          return required(post);
        });
        return check([route], [updateCases(route)]);
      },
      /別のテナントの DB が変わりました/,
    ],
    [
      '応答に別のテナントの ID を混ぜる',
      () => {
        const route = getRoute(async (ctx, id) => {
          const post = required((await find(ctx.db, id))[0]);
          const others = await rows(otherDb, allPosts);
          return { ...post, title: others.map((other) => other.id).join() };
        });
        return check([route], [getCases(route)]);
      },
      /正常な request で、応答に別のテナントの値/,
    ],
    [
      'body の配列の ID を確かめずに保存する',
      () => {
        const route = createRoute(false);
        return check([route], [createCases(route)]);
      },
      /json\.memberIds\[\] を別のテナントの値にすると、自分のテナントの DB が変わりました/,
    ],
    [
      '一覧に別のテナントの行を混ぜる',
      () => {
        const route = listRoute(async (ctx) => [
          ...(await rows(ctx.db, allPosts)),
          ...(await rows(otherDb, allPosts)),
        ]);
        return check([route], [listCases(route)]);
      },
      /応答に別のテナントの値/,
    ],
    [
      '常に 404 を返す',
      () => {
        const route = getRoute(() => Promise.reject(new AppError('not_found')));
        return check([route], [getCases(route)]);
      },
      /2xx のはずが 404/,
    ],
    ['case がない', () => check([getPost], []), /case がありません/],
    [
      'UUID の項目に値を入れる case がない',
      () => check([createPost], [createCases(createPost, false)]),
      /json\.memberIds\[\]: この項目に値を入れる case がありません/,
    ],
    [
      'ID の項目が UUID でない',
      () => {
        const route = defineRoute({
          method: 'post',
          audit: 'none',
          path: '/api/sample',
          access: 'public',
          request: { json: z.strictObject({ tenantIds: z.array(z.string().max(100)).max(10) }) },
          response: null,
          handler: () => undefined,
        });
        return check([route], [], { 'POST /api/sample': 'テスト' });
      },
      /json\.tenantIds\[\]: ID の項目は z\.uuid/,
    ],
    [
      '対象外の理由がない公開 API',
      () => {
        const route = defineRoute({
          method: 'post',
          audit: 'none',
          path: '/api/sample',
          access: 'public',
          response: null,
          handler: () => undefined,
        });
        return check([route], []);
      },
      /対象外の一覧に理由がありません/,
    ],
  ];

  broken.push(
    [
      'module に残した ctx.db を使う',
      () => {
        const route = moduleDbRoute();
        return check([route], [getCases(route)]);
      },
      /もう一方のテナントの正常な request で、2xx のはずが 404/,
    ],
    [
      '一覧を module に cache する',
      () => {
        const route = cachedListRoute();
        return check([route], [listCases(route)]);
      },
      /もう一方のテナントの正常な request で、応答に別のテナントの値/,
    ],
    [
      'ID を key にして cache する',
      () => {
        const route = cachedByIdRoute();
        return check([route], [getCases(route)]);
      },
      /正常な request の後\)、4xx のはずが 200/,
    ],
    [
      '正常な request の後の攻撃が 500 になる',
      () => {
        const route = failsAfterSuccessRoute();
        return check([route], [getCases(route)]);
      },
      /正常な request の後\)、4xx のはずが 500/,
    ],
    [
      'module に置いた context で読む',
      () => {
        const route = heldListRoute();
        return check([route], [listCases(route)]);
      },
      /同時に送ると、応答に別のテナントの値/,
    ],
    [
      'module に置いた context で書く',
      () => {
        const route = heldCreateRoute();
        const definition = defineIsolationCases({
          setup,
          cases: [{ route, request: () => ({ json: { title: 'created' } }) }],
        });
        return check([route], [definition]);
      },
      /同時に送ると、自分のテナントの DB が変わりません/,
    ],
    [
      'ID を含む文字列を受け取る',
      () => {
        const route = defineRoute({
          method: 'post',
          audit: 'none',
          path: '/api/owned',
          access: 'signed_in',
          request: { json: z.strictObject({ target: z.string().max(100) }) },
          response: null,
          handler: () => undefined,
        });
        const definition = defineIsolationCases({
          setup,
          cases: [{ route, request: (d) => ({ json: { target: `post:${d.postId}` } }) }],
        });
        return check([route], [definition]);
      },
      /json\.target: ID を受け取る項目は z\.uuid/,
    ],
    [
      '値が union の複数の選択肢に合う',
      () => {
        const id = z.uuid();
        const route = defineRoute({
          method: 'post',
          audit: 'none',
          path: '/api/open',
          access: 'signed_in',
          request: {
            json: z.union([
              z.strictObject({ id, a: z.string().max(5).optional() }),
              z.strictObject({ id, b: z.string().max(5).optional() }),
            ]),
          },
          response: PostOutput,
          handler: async (ctx, { json }) => required((await find(ctx.db, json.id))[0]),
        });
        const definition = defineIsolationCases({
          setup,
          cases: [{ route, request: (d) => ({ json: { id: d.postId } }) }],
        });
        return check([route], [definition]);
      },
      /z\.discriminatedUnion を使ってください/,
    ],
    [
      'union の片方だけが壊れている',
      () => {
        const route = unionRoute();
        return check([route], [unionCases(route, ['post', 'file'])]);
      },
      /分岐 2\) を別のテナントの値にすると、404 か 400 のはずが 200/,
    ],
    [
      'union の片方の case がない',
      () => {
        const route = unionRoute();
        return check([route], [unionCases(route, ['post'])]);
      },
      /json\.id \(union の分岐 2\): この項目に値を入れる case がありません/,
    ],
    [
      'setup が何も返さない',
      () => {
        const definition = defineIsolationCases({
          setup: () => Promise.resolve(undefined),
          cases: [{ route: listPosts, request: () => ({}) }],
        });
        return check([listPosts], [definition]);
      },
      /setup が、テナントごとに違う値/,
    ],
    [
      'setup が両テナントで同じ値を返す',
      () => {
        const definition = defineIsolationCases({
          setup: () => Promise.resolve({ title: 'same-title' }),
          cases: [{ route: listPosts, request: () => ({}) }],
        });
        return check([listPosts], [definition]);
      },
      /setup が、テナントごとに違う値/,
    ],
    [
      'UUID でない項目で ID を受け取る',
      () => {
        const route = defineRoute({
          method: 'post',
          audit: 'none',
          path: '/api/owned',
          access: 'signed_in',
          request: { json: z.strictObject({ owner: z.string().max(100) }) },
          response: null,
          handler: () => undefined,
        });
        const definition = defineIsolationCases({
          setup,
          cases: [{ route, request: (d) => ({ json: { owner: d.postId } }) }],
        });
        return check([route], [definition]);
      },
      /json\.owner: ID を受け取る項目は z\.uuid/,
    ],
  );

  it('正常な request の後の攻撃が、状態を理由に 409 になる実装は通る', async () => {
    const route = closeRoute();
    const definition = defineIsolationCases({
      setup,
      cases: [
        {
          route,
          request: (d) => ({ params: { postId: d.postId }, json: { memberId: d.memberId } }),
        },
      ],
    });

    expect(await check([route], [definition])).toEqual([]);
  });

  it('loginId は UUID でなくてよい', async () => {
    const route = defineRoute({
      method: 'post',
      audit: 'none',
      path: '/api/sample',
      access: 'public',
      request: { json: z.strictObject({ loginId: z.string().max(100) }) },
      response: null,
      handler: () => undefined,
    });

    expect(await check([route], [], { 'POST /api/sample': 'テスト' })).toEqual([]);
  });

  it.each(broken)('%sと失敗する', async (_name, run, expected) => {
    expect(await run()).toContainEqual(expect.stringMatching(expected));
  });
});
