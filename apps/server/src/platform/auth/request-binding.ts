// static に定義した route に、この request の認証の部品を渡す。index.ts からは公開しない
import type { HostCookies } from '../http/index.ts';
import type { PublicContext } from '../tenant/index.ts';
import type { PasswordService } from './passwords.ts';
import type { AuthService } from './service.ts';
import type { SystemPasswordService } from './system/passwords.ts';
import type { SystemAuthService } from './system/service.ts';

interface Binding {
  readonly service: AuthService;
  readonly passwords: PasswordService;
  readonly system: {
    readonly service: SystemAuthService;
    readonly passwords: SystemPasswordService;
  };
  readonly cookies: HostCookies;
}

const bindings = new WeakMap<PublicContext['request'], Binding>();

export function bindRequest(request: PublicContext['request'], binding: Binding): void {
  bindings.set(request, binding);
}

export function boundTo({ request }: PublicContext): Binding {
  const binding = bindings.get(request);
  if (!binding) throw new Error('createAuth の startRequest を通っていない request です');
  return binding;
}
