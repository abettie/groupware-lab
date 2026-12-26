import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ControlDb } from '../db/control.ts';
import {
  assertSystemContext,
  createPublicContext,
  withSystemAdmin,
  type AuthenticatedSystemAdmin,
  type AuthenticatedUser,
  type PublicContext,
  type TenantContext,
  type UserContext,
} from './index.ts';

/** spread で作り直した値の型。private の項目が落ちる */
type Spread<T> = Pick<T, keyof T>;
type Tenant = TenantContext['tenant'];

// 型の確認は tsc が行う
describe('context の型', () => {
  it('user と tenant は、作り直した値を受け付けない', () => {
    expectTypeOf<Spread<AuthenticatedUser>>().not.toExtend<AuthenticatedUser>();
    expectTypeOf<Spread<Tenant>>().not.toExtend<Tenant>();
    expectTypeOf<AuthenticatedUser>().toExtend<UserContext['user']>();
  });

  it('context は、now を差し替えて作り直せる', () => {
    expectTypeOf<Spread<UserContext>>().toExtend<UserContext>();
  });
});

describe('withSystemAdmin', () => {
  const log = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    child: () => log,
  };
  const base = createPublicContext({ now: new Date(0), log });
  const control = {} as ControlDb;
  const ctx = () => withSystemAdmin(base, control, { id: 'admin' });

  it('now を差し替えた context は使える', () => {
    expect(() => {
      assertSystemContext({ ...ctx(), now: new Date(1) });
    }).not.toThrow();
    expectTypeOf<Spread<AuthenticatedSystemAdmin>>().not.toExtend<AuthenticatedSystemAdmin>();
  });

  it.each([
    ['systemAdmin', () => ({ ...ctx(), systemAdmin: { id: 'other' } })],
    ['ほかの systemAdmin と control', () => ({ ...ctx(), control: {} })],
    ['手書きの context', () => ({ ...base, control, systemAdmin: { id: 'admin' } })],
  ])('%sの差し替えは拒否する', (_name, create) => {
    expect(() => {
      assertSystemContext(create());
    }).toThrow('組が一致しません');
  });

  it('テナントが決まった context は base にできない', () => {
    const tenant = { ...base, tenant: {} } as unknown as PublicContext;

    expect(() => withSystemAdmin(tenant, control, { id: 'admin' })).toThrow('base にできません');
  });
});
