import type { Permission } from '@groupware-lab/contract/common/permission';
import type { ControlDb } from '../db/control.ts';
import type { TenantDb } from '../db/index.ts';
import { assertContext, bindUser } from '../db/internal.ts';

declare const contextBrand: unique symbol;

// private の項目を持つ型は、spread で作り直すと型の error になる。値としては存在しない
declare class Tenant {
  private readonly brand: 'tenant';
  readonly id: string;
}

/** 認証が済んだユーザー。withUser だけが作れる */
declare class AuthenticatedUser {
  private readonly brand: 'user';
  readonly id: string;
  readonly permissions: ReadonlySet<Permission>;
}
export type { AuthenticatedUser };

/** 認証の前。テナントは決まっていない */
export interface PublicContext {
  readonly now: Date;
}

/** テナントが確定した処理。TenantConnections.open だけが作れる */
export interface TenantContext extends PublicContext {
  readonly [contextBrand]: 'tenant';
  readonly tenant: Tenant;
  readonly db: TenantDb;
}

export interface UserContext extends TenantContext {
  readonly user: AuthenticatedUser;
}

/** 共通 DB を使う処理。テナントの DB には届かない */
export interface ControlContext extends PublicContext {
  readonly control: ControlDb;
}

export interface SystemContext extends ControlContext {
  readonly systemAdmin: { readonly id: string };
}

export function withUser(
  ctx: TenantContext,
  user: Pick<AuthenticatedUser, 'id' | 'permissions'>,
): UserContext {
  assertContext(ctx);
  const { id, permissions } = user;
  const authenticated = Object.freeze({ id, permissions }) as AuthenticatedUser;
  bindUser(authenticated, ctx.tenant);
  return Object.freeze({ ...ctx, user: authenticated });
}
