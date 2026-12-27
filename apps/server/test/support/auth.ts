// 認証のテストで使う、本物の DB と createApp + createAuth の組
import { createHash, randomUUID } from 'node:crypto';
import type { AssignableRole } from '@groupware-lab/contract/common/permission';
import { createAuth, type AuthOptions } from '../../src/platform/auth/auth.ts';
import { argon2Hasher, type PasswordHasher } from '../../src/platform/auth/password-hasher.ts';
import { createApp, type AnyRoute, type App } from '../../src/platform/http/index.ts';
import { apiRoutes } from '../../src/entry/routes.ts';
import type { TestCluster, TestTenant } from './cluster.ts';
import { captureLog } from './context.ts';

export const ORIGIN = 'http://127.0.0.1:5173';
export const PASSWORD = 'correct horse battery staple';
export const MINUTE = 60_000;

const digest = (password: string) =>
  `$argon2id$fake$${createHash('sha256').update(password).digest('hex')}`;

/** 回数のテストで使う、速くて呼び出しを数えられる hasher */
export function fakeHasher(beforeVerify: () => Promise<void> = () => Promise.resolve()) {
  const calls = { verify: 0 };
  const hasher: PasswordHasher = {
    hash: (password) => Promise.resolve(digest(password)),
    async verify(passwordHash, password) {
      calls.verify += 1;
      await beforeVerify();
      return passwordHash === digest(password);
    },
  };
  return { hasher, calls };
}

export interface TestUser {
  id: string;
  loginId: string;
  tenantCode: string;
  password: string;
}

export async function addUser(
  tenant: TestTenant,
  options: {
    /** 別のテナントに、同じ ID のユーザーを作る場合 */
    id?: string;
    loginId?: string;
    password?: string;
    hasher?: PasswordHasher;
    disabled?: boolean;
    /** 招待中は、パスワードがまだない */
    invited?: boolean;
    roles?: readonly AssignableRole[];
  } = {},
): Promise<TestUser> {
  const {
    loginId = `u-${randomUUID()}`,
    password = PASSWORD,
    hasher = argon2Hasher,
    disabled = false,
    invited = false,
    id = randomUUID(),
    roles = [],
  } = options;
  await tenant.ops.query(
    `INSERT INTO users (id, login_id, display_name, email, disabled_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, loginId, `name ${loginId}`, `${loginId}@test.example`, disabled ? new Date(0) : null],
  );
  if (!invited) {
    await tenant.ops.query(
      `INSERT INTO user_credentials (user_id, password_hash, session_stamp) VALUES ($1, $2, $3)`,
      [id, await hasher.hash(password), randomUUID()],
    );
  }
  for (const role of roles) {
    await tenant.ops.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [id, role]);
  }
  return { id, loginId, tenantCode: tenant.code, password };
}

export interface SendOptions {
  body?: unknown;
  cookie?: string | undefined;
  ip?: string;
  headers?: Record<string, string>;
}

export interface AuthFixture {
  app: App;
  /** テストが進める時刻 */
  clock: { now: Date; advance(ms: number): void };
  log: ReturnType<typeof captureLog>;
  send(method: string, path: string, options?: SendOptions): Promise<Response>;
  login(user: Partial<TestUser>, options?: SendOptions): Promise<Response>;
  /** ログインして、Cookie の header の値を返す */
  signIn(user: TestUser, options?: SendOptions): Promise<string>;
}

let addresses = 0;
/** 回数の制限がほかのテストと重ならない接続元 */
export const newAddress = () => {
  addresses += 1;
  return `10.${String((addresses >> 16) & 255)}.${String((addresses >> 8) & 255)}.${String(addresses & 255)}`;
};

export function createAuthFixture(
  cluster: TestCluster,
  options: Partial<AuthOptions> & {
    trustedProxyHops?: number;
    /** テスト用の route を足す場合 */
    routes?: readonly AnyRoute[];
  } = {},
): AuthFixture {
  const {
    trustedProxyHops = 1,
    routes = apiRoutes,
    connections = cluster.connections,
    control = cluster.control,
    loginControl = control,
    ...auth
  } = options;
  const clock = {
    now: new Date('2026-06-01T00:00:00.000Z'),
    advance(ms: number) {
      this.now = new Date(this.now.getTime() + ms);
    },
  };
  const log = captureLog();
  const app = createApp({
    routes,
    authenticator: createAuth({ control, loginControl, connections, ...auth }),
    clock: () => clock.now,
    log: log.log,
    appOrigin: ORIGIN,
    trustedProxyHops,
  });

  const send: AuthFixture['send'] = async (method, path, request = {}) => {
    const { body, cookie, ip = newAddress(), headers } = request;
    return app.request(path, {
      method,
      headers: {
        origin: ORIGIN,
        'x-forwarded-for': ip,
        ...(cookie !== undefined && { cookie }),
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...headers,
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  };
  const login: AuthFixture['login'] = ({ tenantCode, loginId, password }, request) =>
    send('POST', '/api/auth/login', { body: { tenantCode, loginId, password }, ...request });

  return {
    app,
    clock,
    log,
    send,
    login,
    async signIn(user, request) {
      const response = await login(user, request);
      const cookie = response.headers.get('set-cookie')?.split(';')[0];
      if (response.status !== 204 || !cookie) {
        throw new Error(`ログインできません: ${String(response.status)}`);
      }
      return cookie;
    },
  };
}
