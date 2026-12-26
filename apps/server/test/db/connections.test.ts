import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { text } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemClock } from '../../src/platform/clock/index.ts';
import { assertSameTenant, idColumn, tenantTable } from '../../src/platform/db/index.ts';
import { tenantPasswordName } from '../../src/platform/secrets/index.ts';
import { scramVerifier } from '../../src/platform/ops/scram.ts';
import type { TenantContext } from '../../src/platform/tenant/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { codeOf, errorOf, messageOf, unavailableReason } from '../support/errors.ts';

const samples = tenantTable.entity('samples', { id: idColumn(), owner: text('owner').notNull() });

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
/** 接続を 1 つだけにして、使い回しを確かめる */
let single: TenantContext;

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  for (const tenant of created.tenants) {
    await tenant.ops.query(
      'CREATE TABLE public.samples (id uuid PRIMARY KEY DEFAULT uuidv7(), owner text NOT NULL)',
    );
    await tenant.ops.query(`GRANT SELECT, INSERT, UPDATE ON public.samples TO ${tenant.appUser}`);
  }
  single = await cluster.createConnections({ poolMax: 1 }).open(a.id, { now: systemClock() });
});

afterAll(() => cluster.close());

const backend = async (ctx: TenantContext) => {
  const result = await ctx.db.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`);
  return result.rows[0]?.pid;
};

/** transaction の中でなければ 25P01 になる */
const outsideTransaction = async (ctx: TenantContext) => {
  expect(await codeOf(ctx.db.execute(sql`SAVEPOINT probe`))).toBe('25P01');
};

describe('テナントが決まらない接続', () => {
  it.each([
    ['undefined', () => undefined as unknown as string],
    ['空', () => ''],
    ['不正な形式', () => "' OR 1=1 --"],
    ['大文字', () => a.id.toUpperCase()],
    ['前後の空白', () => ` ${a.id}`],
    ['存在しない ID', () => randomUUID()],
  ])('%s は開けない', async (_, id) => {
    expect(await unavailableReason(cluster.connections.open(id(), { now: systemClock() }))).toBe(
      'not_found',
    );
  });

  it('context は変更できず、pool に触れる手段がない', async () => {
    const ctx = await a.open();
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(Object.isFrozen(ctx.tenant)).toBe(true);
    expect(Object.isFrozen(ctx.db)).toBe(true);
    expect(ctx.db).not.toHaveProperty('$client');
    expect(ctx.db).not.toHaveProperty('session');
  });

  it('接続には UTC と時間の上限が設定される', async () => {
    const ctx = await a.open();
    const result = await ctx.db.execute(
      sql`SELECT current_setting('TimeZone') AS zone, current_setting('statement_timeout') AS statement,
          current_setting('lock_timeout') AS lock,
          current_setting('idle_in_transaction_session_timeout') AS idle`,
    );
    expect(result.rows).toEqual([{ zone: 'UTC', statement: '15s', lock: '5s', idle: '30s' }]);
  });
});

describe('2 テナントの同時処理', () => {
  it('読み書きと失敗する transaction を混ぜても、取り違えない', async () => {
    const connections = cluster.createConnections({ poolMax: 2 });
    const kept = new Map([
      [a, 0],
      [b, 0],
    ]);
    const work = async (tenant: TestTenant, i: number) => {
      const ctx = await connections.open(tenant.id, { now: systemClock() });
      const check = async (db: Pick<TenantContext['db'], 'execute'>) => {
        const result = await db.execute(sql`SELECT current_database() AS name`);
        expect(result.rows).toEqual([{ name: tenant.database }]);
      };
      const insert = () => ctx.db.insert(samples).values({ owner: tenant.id });
      const count = () => kept.set(tenant, (kept.get(tenant) ?? 0) + 1);
      switch (i % 4) {
        case 0:
          await insert();
          await check(ctx.db);
          count();
          break;
        case 1:
          await ctx.db.transaction(async (tx) => {
            await check(tx);
            await tx.insert(samples).values({ owner: tenant.id });
            await Promise.all([check(tx), check(tx)]);
          });
          count();
          break;
        case 2:
          await errorOf(
            ctx.db.transaction(async (tx) => {
              await tx.insert(samples).values({ owner: tenant.id });
              throw new Error('取り消す');
            }),
          );
          break;
        default: {
          const id = randomUUID();
          const failed = ctx.db.transaction(async (tx) => {
            await tx.insert(samples).values({ id, owner: tenant.id });
            await tx.insert(samples).values({ id, owner: tenant.id });
          });
          expect(await codeOf(failed)).toBe('23505');
        }
      }
    };
    await Promise.all(Array.from({ length: 80 }, (_, i) => work(i % 8 < 4 ? a : b, i)));

    for (const tenant of [a, b]) {
      const rows = await tenant.ops.query(
        'SELECT owner, count(*)::int AS count FROM public.samples GROUP BY owner',
      );
      expect(rows.rows).toEqual([{ owner: tenant.id, count: kept.get(tenant) }]);
    }
  });
});

describe('pool の使い回し', () => {
  it('失敗した transaction の後の接続は、transaction の外にある', async () => {
    const pid = await backend(single);
    await errorOf(single.db.transaction((tx) => tx.execute(sql`SELECT 1 / 0`)));
    expect(await backend(single)).toBe(pid);
    await outsideTransaction(single);
  });

  it('begin を実行したまま返った接続は捨てる', async () => {
    const pid = await backend(single);
    await single.db.execute(sql`begin`);
    expect(await backend(single)).not.toBe(pid);
    await outsideTransaction(single);
  });

  it('失敗した query を握りつぶした transaction は、成功にならない', async () => {
    const id = randomUUID();
    const work = single.db.transaction(async (tx) => {
      await tx.insert(samples).values({ id, owner: a.id });
      await errorOf(tx.execute(sql`SELECT 1 / 0`));
    });
    expect(await messageOf(work)).toContain('commit できません');
    const rows = await a.ops.query('SELECT FROM public.samples WHERE id = $1', [id]);
    expect(rows.rows).toEqual([]);
  });

  it('終わった tx は使えない', async () => {
    const { tx, built } = await single.db.transaction((current) =>
      Promise.resolve({ tx: current, built: current.select().from(samples) }),
    );
    expect(await messageOf(tx.select().from(samples))).toContain('終了した transaction');
    expect(await messageOf(built)).toContain('終了した transaction');
    expect(tx).not.toHaveProperty('transaction');
  });

  it('transaction の中では、db を直接使えない', async () => {
    const outer = single.db.select().from(samples);
    await single.db.transaction(async () => {
      expect(await messageOf(single.db.select().from(samples))).toContain('tx を使って');
      expect(await messageOf(outer)).toContain('tx を使って');
      expect(await messageOf(single.db.transaction(() => Promise.resolve()))).toContain('tx');
    });
    await expect(single.db.select().from(samples).limit(0)).resolves.toEqual([]);
  });
});

describe('tx の取り違え', () => {
  it('同じテナントの ctx と tx だけを受け付ける', async () => {
    const [ctxA, ctxB] = await Promise.all([a.open(), b.open()]);
    await ctxA.db.transaction((txA) => {
      expect(() => {
        assertSameTenant(ctxA, txA);
      }).not.toThrow();
      const rejected = [
        () => {
          assertSameTenant(ctxB, txA);
        },
        () => {
          assertSameTenant({ ...ctxA, tenant: ctxB.tenant }, txA);
        },
        () => {
          assertSameTenant({ ...ctxA, db: ctxB.db }, txA);
        },
        () => {
          assertSameTenant({ tenant: ctxB.tenant, db: { ...ctxB.db } }, { ...txA });
        },
        () => {
          assertSameTenant(ctxA, { ...txA });
        },
        () => {
          assertSameTenant(ctxA, ctxA.db as unknown as typeof txA);
        },
      ];
      for (const call of rejected) expect(call).toThrow('一致しません');
      return Promise.resolve();
    });
    await cluster.control.transaction((controlTx) => {
      expect(() => {
        assertSameTenant(ctxA, controlTx as unknown as never);
      }).toThrow('一致しません');
      return Promise.resolve();
    });
  });
});

describe('接続先の照合', () => {
  const opened = () => cluster.createConnections().open(a.id, { now: systemClock() });
  const version = () => cluster.env.migrations.tenant.latest;

  it.each([
    [
      'tenant_id が違う',
      () => a.ops.query('UPDATE public.tenant_info SET tenant_id = $1', [b.id]),
      () => a.ops.query('UPDATE public.tenant_info SET tenant_id = $1', [a.id]),
      'identity_mismatch',
    ],
    [
      'tenant_info が 2 行',
      () => a.ops.query('INSERT INTO public.tenant_info (tenant_id) VALUES ($1)', [b.id]),
      () => a.ops.query('DELETE FROM public.tenant_info WHERE tenant_id = $1', [b.id]),
      'identity_mismatch',
    ],
    [
      'schema_version が古い',
      () => a.ops.query('UPDATE public.tenant_info SET schema_version = $1', [version() - 1]),
      () => a.ops.query('UPDATE public.tenant_info SET schema_version = $1', [version()]),
      'schema_outdated',
    ],
    [
      'schema_version が null',
      () => a.ops.query('UPDATE public.tenant_info SET schema_version = NULL'),
      () => a.ops.query('UPDATE public.tenant_info SET schema_version = $1', [version()]),
      'schema_outdated',
    ],
  ])('%s と開けず、直すと開ける', async (_, broken, repair, reason) => {
    const connections = cluster.createConnections();
    await broken();
    try {
      expect(await unavailableReason(connections.open(a.id, { now: systemClock() }))).toBe(reason);
    } finally {
      await repair();
    }
    await expect(connections.open(a.id, { now: systemClock() })).resolves.toHaveProperty(
      'tenant.id',
      a.id,
    );
  });

  it('開いた後の新しい接続も照合する', async () => {
    const ctx = await opened();
    // 使い終わった接続は残るので、同時に 2 つ使って新しい接続を作らせる
    await a.ops.query('UPDATE public.tenant_info SET schema_version = NULL');
    try {
      const query = () => ctx.db.execute(sql`SELECT pg_sleep(0.2)`);
      const results = await Promise.allSettled([query(), query()]);
      expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    } finally {
      await a.ops.query('UPDATE public.tenant_info SET schema_version = $1', [version()]);
    }
  });
});

describe('停止中と作成待ち', () => {
  const setStatus = async (status: string) => {
    const control = await cluster.ops(cluster.env.names.controlDatabase);
    await control.query('UPDATE public.tenants SET status = $1 WHERE id = $2', [status, b.id]);
  };

  it.each(['suspended', 'provisioning'])(
    '%s は開けず、使用中の pool は閉じる。戻すと使える',
    async (status) => {
      const connections = cluster.createConnections();
      const ctx = await connections.open(b.id, { now: systemClock() });
      const running = ctx.db.transaction((tx) => tx.execute(sql`SELECT pg_sleep(0.3)`));
      await setStatus(status);
      try {
        expect(await unavailableReason(connections.open(b.id, { now: systemClock() }))).toBe(
          status,
        );
        expect(await unavailableReason(ctx.db.select().from(samples))).toBe('connection_failed');
        await running;
      } finally {
        await setStatus('active');
      }
      const reopened = await connections.open(b.id, { now: systemClock() });
      await expect(reopened.db.select().from(samples).limit(0)).resolves.toEqual([]);
    },
  );
});

describe('password', () => {
  const secretName = () => tenantPasswordName(a.id);

  it('変わったら、読み直して接続する', async () => {
    const ctx = await cluster.createConnections({ poolMax: 3 }).open(a.id, { now: systemClock() });
    const password = `changed-${randomUUID()}`;
    await a.ops.query(`ALTER ROLE ${a.appUser} PASSWORD '${scramVerifier(password)}'`);
    cluster.env.secrets.set(secretName(), password);
    // 3 つ同時に使うと、新しい接続ができる
    const query = () => ctx.db.execute(sql`SELECT pg_sleep(0.2)`);
    await expect(Promise.all([query(), query(), query()])).resolves.toHaveLength(3);
  });

  it('合わなければ失敗し、error に接続先を出さない', async () => {
    const correct = (await cluster.env.secrets.get(secretName())) ?? '';
    cluster.env.secrets.set(secretName(), 'wrong-password');
    try {
      const error = await errorOf(cluster.createConnections().open(a.id, { now: systemClock() }));
      expect(error).toMatchObject({ reason: 'connection_failed', cause: { code: '28P01' } });
      expect(String(error)).not.toContain(a.appUser);
      expect(String(error)).not.toContain(cluster.env.server.host);
    } finally {
      cluster.env.secrets.set(secretName(), correct);
    }
  });
});
