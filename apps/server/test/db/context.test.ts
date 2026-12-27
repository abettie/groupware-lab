import type { Permission } from '@groupware-lab/contract/common/permission';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { systemClock } from '../../src/platform/clock/index.ts';
import { assertSameTenant } from '../../src/platform/db/index.ts';
import { createApp, defineRoute } from '../../src/platform/http/index.ts';
import {
  assertContext,
  withUser,
  type PublicContext,
  type TenantContext,
  type UserContext,
} from '../../src/platform/tenant/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { captureLog, testContext } from '../support/context.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let ctxA: UserContext;
let ctxB: UserContext;

const none = new Set<Permission>();
const signIn = (ctx: TenantContext, id = 'user') => withUser(ctx, { id, permissions: none });

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  ctxA = signIn(await a.open(), 'a');
  ctxB = signIn(await b.open(), 'b');
});

afterAll(() => cluster.close());

/** 型は通らないので、cast して作る */
const tampered: [string, () => object][] = [
  ['tenant の ID', () => ({ ...ctxA, tenant: { id: b.id } })],
  ['別テナントの tenant', () => ({ ...ctxA, tenant: ctxB.tenant })],
  ['別テナントの db', () => ({ ...ctxA, db: ctxB.db })],
  ['別テナントの objects', () => ({ ...ctxA, objects: ctxB.objects })],
  ['別テナントの tenant と db', () => ({ ...ctxA, tenant: ctxB.tenant, db: ctxB.db })],
  ['権限', () => ({ ...ctxA, user: { id: ctxA.user.id, permissions: new Set(['bbs.use']) } })],
  ['別テナントの ctx の user', () => ({ ...ctxA, user: ctxB.user })],
  ['user を外した値', () => ({ ...ctxA, user: undefined })],
];

describe('context の値の差し替え', () => {
  it('作った組と、now の差し替えは使える', async () => {
    const tenant = await a.open();
    for (const ctx of [tenant, ctxA, { ...ctxA, now: new Date(0) }, signIn(ctxA, 'other')]) {
      expect(() => {
        assertContext(ctx);
      }).not.toThrow();
    }
  });

  it.each(tampered)('%sを差し替えると拒否する', async (_, create) => {
    const ctx = create() as UserContext;
    expect(() => {
      assertContext(ctx);
    }).toThrow('組が一致しません');
    expect(() => signIn(ctx)).toThrow('組が一致しません');
    await ctx.db.transaction((tx) => {
      expect(() => {
        assertSameTenant(ctx, tx);
      }).toThrow('一致しません');
      return Promise.resolve();
    });
  });

  it.each(tampered)('認証が%sを差し替えた context は、handler に渡らない', async (_, create) => {
    const handler = vi.fn(() => undefined);
    const { log, entries } = captureLog();
    const app = createApp({
      routes: [
        defineRoute({
          method: 'get',
          path: '/api/probe',
          access: 'signed_in',
          response: null,
          handler,
        }),
      ],
      authenticator: {
        // request と now はそろえて、差し替えだけを確かめる
        authenticateUser: ({ context: { request, now } }) =>
          Promise.resolve({ ...create(), request, now } as UserContext),
        authenticateSystem: () => Promise.resolve(undefined),
      },
      clock: systemClock,
      log,
      appOrigin: 'http://app.example',
      trustedProxyHops: 0,
    });
    expect((await app.request('/api/probe')).status).toBe(500);
    expect(handler).not.toHaveBeenCalled();
    expect(entries()).toMatchObject([{ level: 'error', event: 'request_failed' }]);
  });
});

describe('open', () => {
  it('base からは now、request、log だけを引き継ぐ', async () => {
    const now = new Date(0);
    const base: PublicContext = { ...testContext(), now };
    Object.assign(base, { db: ctxB.db, extra: z.string() });
    const ctx = await cluster.connections.open(a.id, base);
    expect(Object.keys(ctx).sort()).toEqual(['db', 'log', 'now', 'objects', 'request', 'tenant']);
    expect(ctx.now).toBe(now);
    expect(ctx.request).toBe(base.request);
    expect(ctx.db).not.toBe(ctxB.db);
  });

  it.each(['tenant', 'user'])('%s を持つ base は拒否する', async (key) => {
    const base = { ...testContext(), [key]: {} };
    await expect(cluster.connections.open(a.id, base)).rejects.toThrow('base にできません');
  });
});
