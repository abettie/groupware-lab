import { describe, expectTypeOf, it } from 'vitest';
import type { AuthenticatedUser, TenantContext, UserContext } from './index.ts';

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
