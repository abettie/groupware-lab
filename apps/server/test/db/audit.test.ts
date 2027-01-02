// 監査ログが業務の変更と同じ transaction で残り、後から変えられないことを確かめる
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  recordAudit,
  recordControlAudit,
  recordedActions,
} from '../../src/platform/audit/index.ts';
import { systemClock } from '../../src/platform/clock/index.ts';
import { openControlDb, type ControlTx } from '../../src/platform/db/control.ts';
import {
  AppError,
  convertViolation,
  createApp,
  defineRoute,
  type AnyRoute,
} from '../../src/platform/http/index.ts';
import { testOptions } from '../../src/platform/http/test-options.ts';
import { controlPasswordName, tenantPasswordName } from '../../src/platform/secrets/index.ts';
import {
  createTenantConnections,
  withSystemAdmin,
  withUser,
  type ControlContext,
  type SystemContext,
  type TenantContext,
  type UserContext,
} from '../../src/platform/tenant/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { captureLog, testContext } from '../support/context.ts';
import { testObjectStore } from '../support/object-store.ts';
import { codeOf, errorOf } from '../support/errors.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let tenantA: TenantContext;
let ctxA: UserContext;
let system: SystemContext;
let controlOps: pg.Client;

const userId = randomUUID();
const adminId = randomUUID();

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  tenantA = await a.open();
  ctxA = withUser(tenantA, { id: userId, permissions: new Set() });
  system = withSystemAdmin(testContext(), cluster.control, { id: adminId });
  controlOps = await cluster.ops(cluster.env.names.controlDatabase);
  const business =
    'CREATE TABLE sample_business (name text NOT NULL, CONSTRAINT sample_business_name_uq UNIQUE (name))';
  for (const [ops, appUser] of [
    [a.ops, a.appUser],
    [controlOps, cluster.env.names.controlAppUser],
  ] as const) {
    await ops.query(business);
    await ops.query(`GRANT SELECT, INSERT ON sample_business TO ${pg.escapeIdentifier(appUser)}`);
  }
});

afterAll(() => cluster.close());

const insert = (name: string) => sql`INSERT INTO sample_business (name) VALUES (${name})`;

interface Row {
  actor_type: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail: unknown;
  request_id: string;
  ip_address: string | null;
  occurred_at: Date;
}

const rowsOf = async (client: pg.Client, table: string, requestId: string) =>
  (await client.query<Row>(`SELECT * FROM ${table} WHERE request_id = $1`, [requestId])).rows;
const businessCount = async (client: pg.Client, name: string) =>
  (await client.query('SELECT 1 FROM sample_business WHERE name = $1', [name])).rowCount;

// 記録を request の ID で引けるように、呼ぶたびに request を新しくする
const resumed = () => ({ action: 'tenant.resumed', targetId: a.id }) as const;
const userCtx = (): UserContext => ({ ...ctxA, request: testContext().request });
const tenantCtx = (): TenantContext => ({ ...tenantA, request: testContext().request });
const systemCtx = (): SystemContext => ({ ...system, request: testContext().request });

type Failure = 'none' | 'business' | 'audit' | 'throw';
const failures: Failure[] = ['none', 'business', 'audit', 'throw'];

describe('業務の変更と同じ transaction', () => {
  it.each(failures)('テナント DB: %s', async (failure) => {
    const ctx = userCtx();
    const name = randomUUID();
    const work = ctx.db.transaction(async (tx) => {
      await tx.execute(insert(name));
      await recordAudit(ctx, tx, {
        action: 'user.role_changed',
        targetId: failure === 'audit' ? 'not-a-uuid' : userId,
        detail: { roles: { before: [], after: ['announcer'] } },
      });
      if (failure === 'business') await tx.execute(insert(name));
      if (failure === 'throw') throw new Error('x');
    });
    if (failure === 'none') await work;
    else await expect(work).rejects.toThrow();

    const count = failure === 'none' ? 1 : 0;
    expect(await businessCount(a.ops, name)).toBe(count);
    expect(await rowsOf(a.ops, 'audit_logs', ctx.request.id)).toHaveLength(count);
  });

  it.each(failures)('共通 DB: %s', async (failure) => {
    const ctx = systemCtx();
    const name = randomUUID();
    const work = ctx.control.transaction(async (tx) => {
      await tx.execute(insert(name));
      await recordControlAudit(ctx, tx, {
        action: 'tenant.suspended',
        targetId: failure === 'audit' ? 'not-a-uuid' : a.id,
      });
      if (failure === 'business') await tx.execute(insert(name));
      if (failure === 'throw') throw new Error('x');
    });
    if (failure === 'none') await work;
    else await expect(work).rejects.toThrow();

    const count = failure === 'none' ? 1 : 0;
    expect(await businessCount(controlOps, name)).toBe(count);
    expect(await rowsOf(controlOps, 'control_audit_logs', ctx.request.id)).toHaveLength(count);
  });

  it('業務の処理が失敗しても、別の transaction の記録は残る', async () => {
    const ctx = tenantCtx();
    const name = randomUUID();
    await ctx.db.transaction((tx) =>
      recordAudit(ctx, tx, {
        action: 'auth.login_failed',
        targetId: null,
        detail: { reason: 'invalid_credentials' },
        actor: 'anonymous',
      }),
    );
    await expect(
      ctx.db.transaction(async (tx) => {
        await tx.execute(insert(name));
        throw new Error('x');
      }),
    ).rejects.toThrow();

    expect(await businessCount(a.ops, name)).toBe(0);
    expect(await rowsOf(a.ops, 'audit_logs', ctx.request.id)).toMatchObject([
      { actor_type: 'anonymous', actor_id: null, target_type: 'user', target_id: null },
    ]);
  });

  it('操作した人、時刻、request、IP address を context から記録する', async () => {
    const ctx: UserContext = {
      ...ctxA,
      now: new Date('2026-01-02T03:04:05.678Z'),
      request: { id: randomUUID(), ipAddress: '192.0.2.1' },
    };
    await ctx.db.transaction((tx) =>
      recordAudit(ctx, tx, { action: 'auth.login_succeeded', targetId: userId }),
    );

    expect(await rowsOf(a.ops, 'audit_logs', ctx.request.id)).toMatchObject([
      {
        actor_type: 'user',
        actor_id: userId,
        action: 'auth.login_succeeded',
        target_type: 'user',
        target_id: userId,
        detail: {},
        ip_address: '192.0.2.1',
        occurred_at: ctx.now,
      },
    ]);
  });

  it('commit した記録だけを、記録した操作に数える', async () => {
    const committed = systemCtx();
    const thrown = systemCtx();
    const failed = systemCtx();
    const record = (ctx: SystemContext, after: (tx: ControlTx) => Promise<unknown>) =>
      ctx.control.transaction(async (tx) => {
        await recordControlAudit(ctx, tx, resumed());
        await after(tx);
      });

    await record(committed, () => Promise.resolve());
    await expect(record(thrown, () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    // query の失敗を握りつぶすと、commit は rollback になる
    await expect(
      record(failed, (tx) => tx.execute(sql`SELECT no_such_column`).catch(() => undefined)),
    ).rejects.toThrow('commit できません');

    expect([...recordedActions(committed.request)]).toEqual(['tenant.resumed']);
    expect([...recordedActions(thrown.request)]).toEqual([]);
    expect([...recordedActions(failed.request)]).toEqual([]);
  });

  it('一覧にない操作と余分な項目は拒否し、message に値を入れない', async () => {
    const extra = { note: 'S3cretValue' };
    const unknown = { action: 'S3cretValue' } as unknown as {
      action: 'auth.login_succeeded';
      targetId: string;
    };
    for (const entry of [
      unknown,
      { ...unknown, action: 'auth.login_succeeded' as const, targetId: userId, ...extra },
      { action: 'auth.login_succeeded' as const, targetId: 'S3cretValue' },
    ]) {
      const ctx = userCtx();
      const error = await errorOf(ctx.db.transaction((tx) => recordAudit(ctx, tx, entry)));

      expect(String(error)).toContain('監査ログ');
      expect(String(error)).not.toContain('S3cretValue');
    }
  });
});

describe('transaction と操作した人の取り違え', () => {
  const entry = { action: 'auth.login_succeeded', targetId: userId } as const;

  it('別のテナントの tx と、共通 DB の tx は拒否し、どちらにも残らない', async () => {
    const ctx = userCtx();
    const other = await b.open();
    await other.db.transaction(async (tx) => {
      await expect(recordAudit(ctx, tx, entry)).rejects.toThrow('一致しません');
    });
    await cluster.control.transaction(async (tx) => {
      // @ts-expect-error 共通 DB の tx は、テナントの記録に渡せない
      await expect(recordAudit(ctx, tx, entry)).rejects.toThrow('一致しません');
    });
    const admin = systemCtx();
    await ctx.db.transaction(async (tx) => {
      // @ts-expect-error テナントの tx は、共通 DB の記録に渡せない
      const wrong: ControlTx = tx;
      await expect(recordControlAudit(admin, wrong, resumed())).rejects.toThrow(
        '共通 DB の transaction ではありません',
      );
    });

    for (const ops of [a.ops, b.ops]) {
      expect(await rowsOf(ops, 'audit_logs', ctx.request.id)).toEqual([]);
    }
    expect(await rowsOf(controlOps, 'control_audit_logs', admin.request.id)).toEqual([]);
  });

  it('差し替えた systemAdmin では、共通 DB に記録できない', async () => {
    const admin = systemCtx();
    const forged = { ...admin, systemAdmin: { id: randomUUID() } } as unknown as SystemContext;
    await admin.control.transaction(async (tx) => {
      await expect(recordControlAudit(forged, tx, resumed())).rejects.toThrow('組が一致しません');
    });

    expect(await rowsOf(controlOps, 'control_audit_logs', admin.request.id)).toEqual([]);
  });

  it('テナントの記録は、ほかのテナントの DB にない', async () => {
    const ctx = userCtx();
    await ctx.db.transaction((tx) => recordAudit(ctx, tx, entry));

    expect(await rowsOf(a.ops, 'audit_logs', ctx.request.id)).toHaveLength(1);
    expect(await rowsOf(b.ops, 'audit_logs', ctx.request.id)).toEqual([]);
  });

  it('認証した人がいれば、actor を指定できない', async () => {
    const ctx = userCtx();
    const admin = systemCtx();
    const tenantEntry = { ...entry, actor: 'system' } as const;
    const controlEntry = { ...resumed(), actor: 'ops' } as const;
    await ctx.db.transaction(async (tx) => {
      // @ts-expect-error 認証した人がいれば、actor は書けない
      await expect(recordAudit(ctx, tx, tenantEntry)).rejects.toThrow('actor');
    });
    await admin.control.transaction(async (tx) => {
      // @ts-expect-error 認証した人がいれば、actor は書けない
      await expect(recordControlAudit(admin, tx, controlEntry)).rejects.toThrow('actor');
    });
  });

  it('認証した人がいなければ、actor が必須', async () => {
    const ctx = tenantCtx();
    const control: ControlContext = { ...testContext(), control: cluster.control };
    await ctx.db.transaction(async (tx) => {
      // @ts-expect-error 認証した人がいなければ、actor は省けない
      await expect(recordAudit(ctx, tx, entry)).rejects.toThrow('actor');
    });
    await control.control.transaction(async (tx) => {
      const missing = resumed();
      // @ts-expect-error 認証した人がいなければ、actor は省けない
      await expect(recordControlAudit(control, tx, missing)).rejects.toThrow('actor');
      await recordControlAudit(control, tx, { ...resumed(), actor: 'ops' });
    });

    expect(await rowsOf(controlOps, 'control_audit_logs', control.request.id)).toMatchObject([
      { actor_type: 'ops', actor_id: null, target_type: 'tenant', target_id: a.id },
    ]);
  });
});

describe.each(['テナント', '共通'] as const)('%s DB のアプリの user', (placement) => {
  const tenant = placement === 'テナント';
  const table = tenant ? 'audit_logs' : 'control_audit_logs';
  const person = tenant ? 'user' : 'system_admin';
  let app: pg.Client;
  const id = randomUUID();

  const row = (values: Record<string, unknown> = {}) => {
    const all = {
      occurred_at: systemClock(),
      actor_type: 'system',
      action: 'a.b',
      request_id: randomUUID(),
      ...values,
    };
    const names = Object.keys(all);
    return {
      text: `INSERT INTO ${table} (${names.join()}) VALUES (${names.map((_, i) => `$${String(i + 1)}`).join()})`,
      values: Object.values(all),
    };
  };

  beforeAll(async () => {
    const secret = tenant ? tenantPasswordName(a.id) : controlPasswordName;
    app = await cluster.connect({
      user: tenant ? a.appUser : cluster.env.names.controlAppUser,
      password: (await cluster.env.secrets.get(secret)) ?? '',
      database: tenant ? a.database : cluster.env.names.controlDatabase,
    });
    await app.query(row({ id }));
  });

  it('INSERT と SELECT だけができ、行は変わらない', async () => {
    const all = async () =>
      (await app.query<Row>(`SELECT * FROM ${table} WHERE id = $1`, [id])).rows;
    const before = await all();
    const conflict = `INSERT INTO ${table} (id, occurred_at, actor_type, action, request_id)
      VALUES ('${id}', now(), 'system', 'c.d', '${id}') ON CONFLICT (id) DO UPDATE SET action = 'c.d'`;
    for (const statement of [
      `UPDATE ${table} SET action = 'c.d'`,
      `DELETE FROM ${table}`,
      `TRUNCATE ${table}`,
      `DROP TABLE ${table}`,
      `ALTER TABLE ${table} ADD COLUMN x int`,
      `ALTER TABLE ${table} DISABLE TRIGGER ALL`,
      conflict,
      `MERGE INTO ${table} t USING (SELECT '${id}'::uuid AS id) s ON t.id = s.id
       WHEN MATCHED THEN UPDATE SET action = 'c.d'`,
      `MERGE INTO ${table} t USING (SELECT '${id}'::uuid AS id) s ON t.id = s.id
       WHEN MATCHED THEN DELETE`,
    ]) {
      expect([statement, await codeOf(app.query(statement))]).toEqual([statement, '42501']);
    }
    expect(before).toHaveLength(1);
    expect(await all()).toEqual(before);
  });

  it.each([
    ['actor_type', { actor_type: tenant ? 'system_admin' : 'user' }],
    ['actor_id', { actor_type: person }],
    ['actor_id', { actor_type: 'system', actor_id: randomUUID() }],
    ['action', { action: 'login' }],
    ['action', { action: 'axb' }],
    ['target', { target_id: randomUUID() }],
    ['detail', { detail: '[]' }],
  ])('CHECK %s に違反する行は入らない', async (name, values) => {
    await expect(app.query(row(values))).rejects.toMatchObject({
      code: '23514',
      constraint: `${table}_${name}_ck`,
    });
  });

  it('認証した人の actor_type は、actor_id があれば入る', async () => {
    await expect(
      app.query(row({ actor_type: person, actor_id: randomUUID() })),
    ).resolves.toBeDefined();
  });
});

describe('API', () => {
  const secret = 'S3cretValue';

  async function call(
    route: AnyRoute,
    authenticate: (base: ReturnType<typeof testContext>) => Promise<UserContext> = (base) =>
      cluster.connections
        .open(a.id, base)
        .then((ctx) => withUser(ctx, { id: userId, permissions: new Set() })),
  ) {
    const { log, lines, entries } = captureLog();
    const app = createApp({
      routes: [route],
      authenticator: {
        authenticateUser: ({ context }) => authenticate(context),
        authenticateSystem: () => Promise.resolve(undefined),
      },
      clock: systemClock,
      log,
      appOrigin: testOptions.appOrigin,
      trustedProxyHops: 0,
    });
    const res = await app.request(route.path, {
      method: route.method.toUpperCase(),
      headers: { origin: testOptions.appOrigin },
    });
    const text = await res.text();
    const exposed = `${text}${JSON.stringify([...res.headers])}${lines.join()}`;
    return { status: res.status, text, exposed, entries: entries() };
  }

  const post = (handler: (ctx: UserContext) => Promise<void>) =>
    defineRoute({
      method: 'post',
      path: '/api/sample',
      access: 'signed_in',
      response: null,
      audit: 'none',
      handler: async (ctx) => {
        await handler(ctx);
        return undefined;
      },
    });

  const errors: [name: string, run: (ctx: UserContext) => Promise<void>, hidden: string[]][] = [
    [
      '存在しない列',
      async (ctx) => {
        await ctx.db.execute(sql`SELECT no_such_column_s3cret FROM sample_business`);
      },
      ['no_such_column', 'SELECT'],
    ],
    [
      '値を含む一意制約違反',
      async (ctx) => {
        await ctx.db.execute(insert(secret));
        await ctx.db.execute(insert(secret));
      },
      [secret, 'INSERT'],
    ],
    [
      '接続できない host',
      async () => {
        const control = openControlDb({
          server: { host: 'internal-s3cret.invalid', port: 5432, tls: 'disabled' },
          password: () => Promise.resolve(secret),
          max: 1,
        });
        try {
          await control.db.execute(sql`SELECT 1`);
        } finally {
          await control.close();
        }
      },
      ['internal-s3cret', secret],
    ],
    [
      'SQL、password、別テナントの ID、stack を入れた例外',
      () =>
        Promise.reject(
          new Error(`SELECT 1 password=${secret} ${b.id}\n    at ${secret}`, {
            cause: new Error(secret),
          }),
        ),
      [secret, 'SELECT'],
    ],
  ];

  it.each(errors)('%sの内容は、応答と log に出ない', async (_name, run, hidden) => {
    const { status, text, exposed, entries } = await call(post(run));

    expect(status).toBe(500);
    const { error } = JSON.parse(text) as { error: { requestId: string } };
    expect(error).toEqual({ code: 'internal_error', requestId: error.requestId });
    expect(entries).toMatchObject([
      { event: 'request_failed', requestId: error.requestId, tenantId: a.id },
    ]);
    for (const value of [...hidden, b.id]) expect(exposed).not.toContain(value);
    expect(exposed).not.toContain(userId);
  });

  it('接続できないテナントの DB は 503 で、host を出さない', async () => {
    const connections = createTenantConnections({
      control: cluster.control,
      server: { host: 'internal-s3cret.invalid', port: 5432, tls: 'disabled' },
      secrets: cluster.env.secrets,
      objectStore: testObjectStore,
      poolMax: 1,
      requiredSchemaVersion: cluster.env.migrations.tenant.latest,
    });
    try {
      const { status, exposed, entries } = await call(
        post(() => Promise.resolve()),
        async (base) =>
          withUser(await connections.open(a.id, base), { id: userId, permissions: new Set() }),
      );

      expect(status).toBe(503);
      expect(entries).toMatchObject([{ error: { reason: 'connection_failed' } }]);
      expect(exposed).not.toContain('internal-s3cret');
    } finally {
      await connections.close();
    }
  });

  it('対応表にある制約の違反は、機能の code にする', async () => {
    const name = randomUUID();
    const { status, text, exposed } = await call(
      post(async (ctx) => {
        await ctx.db.execute(insert(name));
        await convertViolation({ sample_business_name_uq: 'name_taken' }, () =>
          ctx.db.execute(insert(name)),
        );
      }),
    );

    expect(status).toBe(409);
    expect(text).toContain('name_taken');
    expect(exposed).not.toContain(name);
  });

  const record = (ctx: UserContext) =>
    ctx.db.transaction((tx) =>
      recordAudit(ctx, tx, { action: 'auth.login_succeeded', targetId: userId }),
    );

  it('応答の requestId と、log、監査ログの request_id が同じ', async () => {
    const route = defineRoute({
      method: 'post',
      path: '/api/sample',
      access: 'signed_in',
      response: null,
      audit: ['auth.login_succeeded'],
      handler: async (ctx) => {
        await record(ctx);
        throw new AppError('invalid_state');
      },
    });

    const { text, entries } = await call(route);

    const { error } = JSON.parse(text) as { error: { requestId: string } };
    expect(entries).toMatchObject([{ requestId: error.requestId }]);
    expect(await rowsOf(a.ops, 'audit_logs', error.requestId)).toHaveLength(1);
  });

  const declared = (
    audit: Parameters<typeof defineRoute>[0]['audit'] & {},
    run: (ctx: UserContext) => Promise<unknown>,
  ) =>
    defineRoute({
      method: 'post',
      path: '/api/sample',
      access: 'signed_in',
      response: null,
      audit,
      handler: async (ctx) => {
        await run(ctx);
        return undefined;
      },
    });
  const nothing = () => Promise.resolve();
  const when = { when: '条件', actions: ['auth.login_succeeded'] } as const;

  const rolledBack = (ctx: UserContext) =>
    ctx.db
      .transaction(async (tx) => {
        await recordAudit(ctx, tx, { action: 'auth.login_succeeded', targetId: userId });
        throw new Error('x');
      })
      .catch(() => undefined);

  it.each([
    ['記録して、宣言のとおり', ['auth.login_succeeded'] as const, record, 204],
    ['必須なのに記録がない', ['auth.login_succeeded'] as const, nothing, 500],
    ['none なのに記録した', 'none' as const, record, 500],
    ['宣言にない操作を記録した', ['user.role_changed'] as const, record, 500],
    ['条件付きで記録しない', when, nothing, 204],
    ['条件付きで記録した', when, record, 204],
    ['失敗を握りつぶした transaction の記録', ['auth.login_succeeded'] as const, rolledBack, 500],
    ['条件付きで、rollback した', when, rolledBack, 204],
  ])('%s', async (_name, audit, run, expected) => {
    expect((await call(declared(audit, run))).status).toBe(expected);
  });
});
