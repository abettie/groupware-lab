import type { ControlDb } from '../db/control.ts';
import type { Authenticator } from '../http/index.ts';
import type { TenantConnections } from '../tenant/index.ts';
import { defaultAuthLimits, type AuthLimits } from './limits.ts';
import { argon2Hasher, type PasswordHasher } from './password-hasher.ts';
import { bindRequest } from './request-binding.ts';
import { createAuthService } from './service.ts';

export interface AuthOptions {
  readonly control: ControlDb;
  readonly connections: TenantConnections;
  /** テストが上書きする。指定した項目は、まとまりごと置き換える */
  readonly limits?: Partial<AuthLimits>;
  readonly hasher?: PasswordHasher;
}

export function createAuth({
  control,
  connections,
  limits,
  hasher = argon2Hasher,
}: AuthOptions): Authenticator {
  const service = createAuthService({
    control,
    connections,
    hasher,
    limits: { ...defaultAuthLimits, ...limits },
  });
  return {
    startRequest: ({ context, cookies }) => {
      bindRequest(context.request, { service, cookies });
    },
    authenticateUser: ({ context, cookies }) => service.authenticate(context, cookies),
    // システム管理者のログインは T-16
    authenticateSystem: () => Promise.resolve(undefined),
  };
}
