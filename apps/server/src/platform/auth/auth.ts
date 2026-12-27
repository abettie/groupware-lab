import type { ControlDb } from '../db/control.ts';
import type { Authenticator } from '../http/index.ts';
import type { TenantConnections } from '../tenant/index.ts';
import { defaultAuthLimits, type AuthLimits } from './limits.ts';
import { argon2Hasher, type PasswordHasher } from './password-hasher.ts';
import { createPasswordPolicy } from './password-policy.ts';
import { createPasswordService } from './passwords.ts';
import { bindRequest } from './request-binding.ts';
import { createAuthRuntime } from './runtime.ts';
import { createAuthService } from './service.ts';
import { createSystemPasswordService } from './system/passwords.ts';
import { createSystemAuthService } from './system/service.ts';

export interface AuthOptions {
  readonly control: ControlDb;
  /** ログインの処理だけが使う。ほかの request と接続を取り合わないようにする */
  readonly loginControl: ControlDb;
  readonly connections: TenantConnections;
  /** テストが上書きする。指定した項目は、まとまりごと置き換える */
  readonly limits?: Partial<AuthLimits>;
  readonly hasher?: PasswordHasher;
}

export function createAuth({
  control,
  loginControl,
  connections,
  limits,
  hasher = argon2Hasher,
}: AuthOptions): Authenticator {
  const runtime = createAuthRuntime({
    control,
    loginControl,
    connections,
    hasher,
    limits: { ...defaultAuthLimits, ...limits },
  });
  const service = createAuthService(runtime);
  const policy = createPasswordPolicy();
  const passwords = createPasswordService(runtime, policy);
  const system = {
    service: createSystemAuthService(runtime),
    passwords: createSystemPasswordService(runtime, policy),
  };
  return {
    startRequest: ({ context, cookies }) => {
      bindRequest(context.request, { service, passwords, system, cookies });
    },
    authenticateUser: ({ context, cookies }) => service.authenticate(context, cookies),
    authenticateSystem: ({ context, cookies }) => system.service.authenticate(context, cookies),
  };
}
