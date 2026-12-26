// job の登録が、業務の変更と同じ transaction で行われることを確かめる
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';
import {
  defineControlJob,
  defineJob,
  enqueue,
  enqueueControl,
  enqueueControlMany,
  enqueueMany,
  handleControlJob,
  handleJob,
  jobField,
} from '../../src/platform/jobs/index.ts';
import {
  createPublicContext,
  type TenantConnections,
  type TenantContext,
} from '../../src/platform/tenant/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { testContext } from '../support/context.ts';
import { errorOf, messageOf } from '../support/errors.ts';
import { createMarks, jobRows, marks } from '../support/jobs.ts';

const work = defineJob({ name: 'sample.work', data: { id: jobField.id() } });
const unsynced = defineJob({ name: 'sample.unsynced', data: {} });
const controlWork = defineControlJob({ name: 'sample.control', data: { id: jobField.id() } });

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(2, {
    tenant: [handleJob(work, async () => {})],
    control: [handleControlJob(controlWork, async () => {})],
  });
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  await createMarks(a);
});

afterAll(() => cluster.close());

const addMark = (id: string) => sql`INSERT INTO sample_marks (ref) VALUES (${id})`;
const queued = async (tenant: TestTenant) =>
  (await jobRows(tenant.ops, work.name)).map((job) => job.data?.data?.['id']);

const opened: TenantConnections[] = [];
// test ごとに閉じて、pool を積み上げない
afterEach(async () => {
  await Promise.all(opened.splice(0).map((connections) => connections.close()));
});

const openWith = (tenant: TestTenant, poolMax: number): Promise<TenantContext> => {
  const connections = cluster.createConnections({ poolMax });
  opened.push(connections);
  return connections.open(tenant.id, testContext());
};

/** pool の接続が 1 本の context。pool から別の接続を取ると、時間切れになる */
const single = (tenant: TestTenant) => openWith(tenant, 1);

describe('enqueue', () => {
  it('pool の接続が 1 本でも登録でき、commit すると業務の変更と job の両方が残る', async () => {
    const ctx = await single(a);
    const id = randomUUID();
    await ctx.db.transaction(async (tx) => {
      await tx.execute(addMark(id));
      await enqueue(ctx, tx, work, { id });
    });
    // 2 回目は、開始の済んだ送信用の object を使う
    const next = randomUUID();
    await ctx.db.transaction((tx) => enqueue(ctx, tx, work, { id: next }));

    expect(await marks(a)).toContain(id);
    expect(await queued(a)).toEqual(expect.arrayContaining([id, next]));
    const [row] = await jobRows(a.ops, work.name);
    expect(row?.data?.originRequestId).toBe(ctx.request.id);
  });

  it('rollback すると job も残らない', async () => {
    const ctx = await single(a);
    const id = randomUUID();
    const work1 = ctx.db.transaction(async (tx) => {
      await tx.execute(addMark(id));
      await enqueue(ctx, tx, work, { id });
      throw new Error('取り消し');
    });

    expect(await messageOf(work1)).toBe('取り消し');
    expect(await marks(a)).not.toContain(id);
    expect(await queued(a)).not.toContain(id);
  });

  it('最初の transaction が同時に 2 つでも、それぞれ自分の transaction で登録する', async () => {
    const ctx = await openWith(a, 2);
    const ids = [randomUUID(), randomUUID()];
    await Promise.all(ids.map((id) => ctx.db.transaction((tx) => enqueue(ctx, tx, work, { id }))));

    expect(await queued(a)).toEqual(expect.arrayContaining(ids));
  });

  it('別のテナントの tx は使えない', async () => {
    const [ctxA, ctxB] = [await single(a), await single(b)];
    const attempt = ctxB.db.transaction((tx) => enqueue(ctxA, tx, work, { id: randomUUID() }));

    expect(await messageOf(attempt)).toContain('テナントが一致しません');
    expect(await queued(b)).toEqual([]);
  });

  it('1000 件を超える登録と、空の配列', async () => {
    const ctx = await single(b);
    await ctx.db.transaction((tx) => enqueueMany(ctx, tx, work, []));
    const ids = Array.from({ length: 1001 }, () => ({ id: randomUUID() }));
    await ctx.db.transaction((tx) => enqueueMany(ctx, tx, work, ids));

    expect(await queued(b)).toHaveLength(1001);
  });

  it('startAfter の日時まで実行できない', async () => {
    const ctx = await single(a);
    const id = randomUUID();
    const startAfter = new Date('2099-01-01T00:00:00Z');
    await ctx.db.transaction((tx) => enqueue(ctx, tx, work, { id }, { startAfter }));

    const result = await a.ops.query<{ start_after: Date }>(
      `SELECT start_after FROM pgboss.job WHERE data->'data'->>'id' = $1`,
      [id],
    );
    expect(result.rows[0]?.start_after).toEqual(startAfter);
  });

  it('許可していない値は登録できず、message に値が出ない', async () => {
    const ctx = await single(a);
    const value = 'secret-body-text';
    const attempt = ctx.db.transaction((tx) => enqueue(ctx, tx, work, { id: value }));
    const extra = ctx.db.transaction((tx) =>
      enqueue(ctx, tx, work, { id: randomUUID(), ...{ body: value } }),
    );

    for (const failed of [attempt, extra]) {
      const error = await errorOf(failed);
      expect((error as Error).message).toBe('job の data が正しくありません: sample.work');
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(value);
    }
  });

  it('queue がなければ、ops の migrate を案内する。その後の登録は成功する', async () => {
    const ctx = await single(a);
    const attempt = ctx.db.transaction((tx) => enqueue(ctx, tx, unsynced, {}));

    expect(await messageOf(attempt)).toContain('ops の migrate を実行してください');
    await ctx.db.transaction((tx) => enqueue(ctx, tx, work, { id: randomUUID() }));
  });

  it('共通 DB の job を、同じ transaction で登録する', async () => {
    const ctx = Object.freeze({
      ...createPublicContext({ now: testContext().now, log: testContext().log }),
      control: cluster.control,
    });
    const ids = [randomUUID(), randomUUID()] as const;
    await cluster.control.transaction((tx) => enqueueControl(ctx, tx, controlWork, { id: ids[0] }));
    await cluster.control.transaction((tx) =>
      enqueueControlMany(ctx, tx, controlWork, [{ id: ids[1] }]),
    );

    const client = await cluster.ops(cluster.env.names.controlDatabase);
    const rows = await jobRows(client, controlWork.name);
    // 時計が戻ることがあるので、登録の順は確かめない
    expect(rows.map((row) => row.data?.data?.['id']).sort()).toEqual([...ids].sort());
  });
});

describe('job の定義', () => {
  it('型と実行時の両方で、許可した部品だけを受け付ける', () => {
    const text = { type: 'string' } as const;
    // @ts-expect-error jobField の部品ではない
    expect(() => defineJob({ name: 'sample.bad', data: { body: text } })).toThrow('jobField');
    expect(() =>
      // @ts-expect-error data がある job は定期実行にできない
      defineJob({ name: 'sample.bad', data: { id: jobField.id() }, schedule: '0 3 * * *' }),
    ).toThrow('定期実行');
    expect(() => defineJob({ name: 'bad', data: {} })).toThrow('名前');
    expect(() => defineJob({ name: 'sample.bad', data: {}, timeoutSeconds: 301 })).toThrow('300');
    expect(defineJob({ name: 'sample.daily', data: {}, schedule: '0 3 * * *' }).schedule).toBe(
      '0 3 * * *',
    );
  });

  it('テナントの job と共通 DB の job を混ぜられない', () => {
    const tenantHandler = handleJob(work, async (_ctx, _tx, data) => {
      expectTypeOf(data).toEqualTypeOf<{ id: string }>();
      await Promise.resolve();
    });
    const check = () => {
      // @ts-expect-error 共通 DB の job は handleJob にできない
      handleJob(controlWork, async () => {});
      // @ts-expect-error テナントの job は handleControlJob にできない
      handleControlJob(work, async () => {});
    };
    const wrongData = (ctx: TenantContext) =>
      ctx.db.transaction(async (tx) => {
        // @ts-expect-error data の項目の名前が違う
        await enqueue(ctx, tx, work, { postId: randomUUID() });
        // @ts-expect-error 共通 DB の job は enqueue できない
        await enqueue(ctx, tx, controlWork, { id: randomUUID() });
      });
    expect([tenantHandler.kind, check, wrongData]).toHaveLength(3);
  });
});
