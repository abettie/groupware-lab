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

const updateRequest = { params, json: z.strictObject({ title: z.string() }) };
const rename = (db: TenantDb, id: string, title: string) =>
  rows(db, sql`UPDATE sample_posts SET title = ${title} WHERE id = ${id} RETURNING id, title`);

function updateRoute(handler: (ctx: UserContext, id: string, title: string) => Promise<Post>) {
  return defineRoute({
    method: 'patch',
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
    path: '/api/posts',
    access: 'signed_in',
    request: { json: z.strictObject({ title: z.string(), memberIds: z.array(z.uuid()) }) },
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
          path: '/api/sample',
          access: 'public',
          request: { json: z.strictObject({ tenantIds: z.array(z.string()) }) },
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

  it.each(broken)('%sと失敗する', async (_name, run, expected) => {
    expect(await run()).toContainEqual(expect.stringMatching(expected));
  });
});
