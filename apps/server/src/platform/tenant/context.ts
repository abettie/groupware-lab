import type { Permission } from '@groupware-lab/contract/common/permission';
import type { ControlDb } from '../db/control.ts';
import type { TenantDb } from '../db/index.ts';

declare const contextBrand: unique symbol;

/** 認証の前。テナントは決まっていない */
export interface PublicContext {
  readonly now: Date;
}

/** テナントが確定した処理。TenantConnections.open だけが作れる */
export interface TenantContext extends PublicContext {
  readonly [contextBrand]: 'tenant';
  readonly tenant: { readonly id: string };
  readonly db: TenantDb;
}

export interface AuthenticatedUser {
  readonly id: string;
  readonly permissions: ReadonlySet<Permission>;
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

export function withUser(ctx: TenantContext, user: AuthenticatedUser): UserContext {
  return Object.freeze({ ...ctx, user });
}
