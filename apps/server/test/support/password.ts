// パスワードの設定と変更のテストの共通部品
import type pg from 'pg';
import { authTenantJobs } from '../../src/platform/auth/index.ts';
import { defaultAuthLimits } from '../../src/platform/auth/limits.ts';
import { argon2Hasher, type PasswordHasher } from '../../src/platform/auth/password-hasher.ts';
import type { TenantJobHandler } from '../../src/platform/jobs/index.ts';
import { runTenantJob } from '../../src/platform/jobs/run.ts';
import { createPublicContext } from '../../src/platform/tenant/index.ts';
import { createAuthFixture, type AuthFixture, type TestUser } from './auth.ts';
import type { TestCluster, TestTenant } from './cluster.ts';
import { silentLog } from './context.ts';
import { createTestMailer } from './jobs.ts';

export const NEW_PASSWORD = 'my brand new passphrase 2026';

/** 申請の応答を待たせない */
export const fastReset = { ...defaultAuthLimits.passwordReset, minResponseMs: 0 };

export const passwordFixture = (
  cluster: TestCluster,
  options: Parameters<typeof createAuthFixture>[1] = {},
) => createAuthFixture(cluster, { limits: { passwordReset: fastReset }, ...options });

const [resetHandler, linkHandler, changedHandler] = authTenantJobs;
export const passwordHandlers = { resetHandler, linkHandler, changedHandler };

/** job を 1 回実行して、送ったメールを返す */
export async function runPasswordJob(
  cluster: TestCluster,
  tenant: TestTenant,
  handler: TenantJobHandler,
  data: unknown,
  now: Date,
) {
  const base = createPublicContext({ now, log: silentLog });
  const ctx = await cluster.connections.open(tenant.id, base);
  const { mailer, sent } = createTestMailer();
  await runTenantJob(handler, ctx, data, { mailer, signal: new AbortController().signal });
  return sent;
}

export const tokenIn = (text: string) => {
  const token = /#tenant=[a-z0-9-]+&token=([A-Za-z0-9_-]{43})\s/.exec(text)?.[1];
  if (!token) throw new Error('メールにリンクがありません');
  return token;
};

/** worker と同じ処理でリンクを発行して、token を返す */
export async function issueToken(
  cluster: TestCluster,
  tenant: TestTenant,
  user: Pick<TestUser, 'id'>,
  now: Date,
): Promise<string> {
  const sent = await runPasswordJob(cluster, tenant, linkHandler, { userId: user.id }, now);
  return tokenIn(sent[0]?.text ?? '');
}

export const setRequest = (
  fixture: AuthFixture,
  tenantCode: string,
  token: string,
  newPassword = NEW_PASSWORD,
  ip?: string,
) =>
  fixture.send('POST', '/api/auth/password/set', {
    body: { tenantCode, token, newPassword },
    ...(ip !== undefined && { ip }),
  });

export const changeRequest = (
  fixture: AuthFixture,
  cookie: string,
  currentPassword: string,
  newPassword = NEW_PASSWORD,
  ip?: string,
) =>
  fixture.send('POST', '/api/me/password', {
    cookie,
    body: { currentPassword, newPassword },
    ...(ip !== undefined && { ip }),
  });

export const errorCode = async (res: Response) =>
  ((await res.json()) as { error: { code: string } }).error.code;

/** hash の計算を、open するまで止める */
export function gatedHasher() {
  let release: () => void = () => undefined;
  let gate: Promise<void> | undefined;
  const calls = { hash: 0, waiting: 0 };
  const hasher: PasswordHasher = {
    async hash(password) {
      calls.hash += 1;
      calls.waiting += 1;
      await gate;
      calls.waiting -= 1;
      return argon2Hasher.hash(password);
    },
    verify: (passwordHash, password) => argon2Hasher.verify(passwordHash, password),
  };
  return {
    hasher,
    calls,
    hold() {
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    open() {
      release();
    },
  };
}

export const auditRows = async (client: pg.Client, userId: string) =>
  (
    await client.query<{ action: string; actor_type: string; detail: unknown }>(
      'SELECT action, actor_type, detail FROM audit_logs WHERE target_id = $1 ORDER BY id',
      [userId],
    )
  ).rows;
