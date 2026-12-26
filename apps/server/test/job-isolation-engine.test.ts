// job の分離テストの engine が、誤った実装と case の書き忘れを見つけることを確かめる
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  defineJob,
  handleJob,
  handleMailJob,
  jobField,
  type TenantJobHandler,
} from '../src/platform/jobs/index.ts';
import type { TenantDb, TenantTx } from '../src/platform/db/index.ts';
import { defineMailTemplate, mail, mailField } from '../src/platform/mail/index.ts';
import type { UserContext } from '../src/platform/tenant/index.ts';
import { createTestTenants } from './support/cluster.ts';
import {
  checkJobIsolation,
  defineJobIsolationCases,
  type JobIsolationCases,
} from './support/job-isolation.ts';

let cluster: Awaited<ReturnType<typeof createTestTenants>>;
/** 誤った実装が使う、別のテナントの DB */
let otherDb: TenantDb;

beforeAll(async () => {
  cluster = await createTestTenants(2);
  for (const { ops, appUser } of cluster.tenants) {
    await ops.query(
      `CREATE TABLE sample_posts (id uuid PRIMARY KEY DEFAULT uuidv7(), title text NOT NULL,
         seen int NOT NULL DEFAULT 0);
       GRANT SELECT, INSERT, UPDATE ON sample_posts TO ${pg.escapeIdentifier(appUser)}`,
    );
  }
  const [, other] = cluster.tenants;
  if (!other) throw new Error('テナントが 2 件必要です');
  otherDb = (await other.open()).db;
});

afterAll(() => cluster.close());

const template = defineMailTemplate({
  subject: 'お知らせ',
  params: { title: mailField.line(200) },
  body: ({ title }) => title,
});

const job = defineJob({ name: 'sample.post', data: { postId: jobField.id() } });

async function findTitle(db: TenantDb | TenantTx, id: string) {
  const result = await db.execute<{ title: string }>(
    sql`SELECT title FROM sample_posts WHERE id = ${id}`,
  );
  return result.rows[0]?.title;
}

const touch = (db: TenantDb | TenantTx, id: string) =>
  db.execute(sql`UPDATE sample_posts SET seen = seen + 1 WHERE id = ${id}`);

async function setup(ctx: UserContext) {
  const title = `投稿 ${randomUUID()}`;
  const result = await ctx.db.execute<{ id: string }>(
    sql`INSERT INTO sample_posts (title) VALUES (${title}) RETURNING id`,
  );
  return { postId: result.rows[0]?.id ?? '', title };
}

const casesFor = (handler: TenantJobHandler<{ postId: ReturnType<typeof jobField.id> }>) =>
  defineJobIsolationCases({
    setup,
    cases: [{ handler, data: (d) => ({ postId: d.postId }) }],
  });

const check = (handlers: TenantJobHandler[], definitions: JobIsolationCases[]) =>
  checkJobIsolation({ handlers, definitions }, () => Promise.resolve(cluster));

const good = handleMailJob(job, async (_ctx, tx, { postId }) => {
  await touch(tx, postId);
  const title = await findTitle(tx, postId);
  return title === undefined ? null : mail(template, 'user@example.com', { title });
});

describe('job の分離テストの engine', () => {
  it('正しい実装は合格する', async () => {
    expect(await check([good], [casesFor(good)])).toEqual([]);
  });

  it('別のテナントの DB を変える実装を見つける', async () => {
    const writer = handleJob(job, async (_ctx, _tx, { postId }) => {
      await touch(otherDb, postId);
    });
    const failures = await check([writer], [casesFor(writer)]);

    expect(failures.join('\n')).toContain('別のテナントの DB が変わりました');
  });

  it('別のテナントの値を送るメールを見つける', async () => {
    const leak = handleMailJob(job, async (_ctx, tx, { postId }) => {
      const title = (await findTitle(tx, postId)) ?? (await findTitle(otherDb, postId));
      return title === undefined ? null : mail(template, 'user@example.com', { title });
    });
    const failures = await check([leak], [casesFor(leak)]);

    expect(failures.join('\n')).toContain('メールに別のテナントの値があります');
  });

  it('知らない ID で自分のテナントを変える実装と、正常な data で失敗する実装を見つける', async () => {
    const creator = handleJob(job, async (_ctx, tx) => {
      await tx.execute(sql`INSERT INTO sample_posts (title) VALUES ('x')`);
    });
    const failing = handleJob(job, () => Promise.reject(new Error('失敗')));

    expect((await check([creator], [casesFor(creator)])).join('\n')).toContain(
      '自分のテナントの DB が変わりました',
    );
    expect((await check([failing], [casesFor(failing)])).join('\n')).toContain('失敗しました');
  });

  it('case の書き忘れ、登録されていない job、固定の値を見つける', async () => {
    expect(await check([good], [])).toEqual(['sample.post: case がありません']);
    expect(await check([], [casesFor(good)])).toEqual(['sample.post: 登録されていない job です']);
    const id = randomUUID();
    const fixed = defineJobIsolationCases({
      setup,
      cases: [{ handler: good, data: () => ({ postId: id }) }],
    });
    expect((await check([good], [fixed])).join('\n')).toContain('テナントごとに違う値');
  });
});
