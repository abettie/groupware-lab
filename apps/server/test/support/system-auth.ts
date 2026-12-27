// システム管理者のテストの共通部品
import { randomUUID } from 'node:crypto';
import { authControlJobs } from '../../src/platform/auth/index.ts';
import type { PasswordHasher } from '../../src/platform/auth/password-hasher.ts';
import { runControlJob } from '../../src/platform/jobs/run.ts';
import { createPublicContext } from '../../src/platform/tenant/index.ts';
import { PASSWORD, type AuthFixture, type SendOptions } from './auth.ts';
import type { TestCluster } from './cluster.ts';
import { silentLog } from './context.ts';
import { createTestEvents, createTestMailer, jobRows } from './jobs.ts';

export const controlOps = (cluster: TestCluster) => cluster.ops(cluster.env.names.controlDatabase);

export const newLoginId = () => `sys-${randomUUID()}`;

/** ops を通さずに作る。招待中は、パスワードがまだない */
export async function addSystemAdmin(
  cluster: TestCluster,
  hasher: PasswordHasher,
  options: { disabled?: boolean; invited?: boolean } = {},
) {
  const client = await controlOps(cluster);
  const loginId = newLoginId();
  const id = randomUUID();
  await client.query(
    'INSERT INTO system_admins (id, login_id, email, disabled_at) VALUES ($1, $2, $3, $4)',
    [id, loginId, `${loginId}@test.example`, options.disabled ? new Date(0) : null],
  );
  if (!options.invited) {
    await client.query(
      `INSERT INTO system_admin_credentials (system_admin_id, password_hash, session_stamp)
       VALUES ($1, $2, $3)`,
      [id, await hasher.hash(PASSWORD), randomUUID()],
    );
  }
  return { id, loginId, password: PASSWORD };
}

export const systemLogin = (
  fixture: AuthFixture,
  { loginId, password }: { loginId: string; password: string },
  options: SendOptions = {},
) => fixture.send('POST', '/api/system/auth/login', { body: { loginId, password }, ...options });

/** ログインして、Cookie の header の値を返す */
export async function systemSignIn(
  fixture: AuthFixture,
  admin: { loginId: string; password: string },
  options: SendOptions = {},
): Promise<string> {
  const response = await systemLogin(fixture, admin, options);
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (response.status !== 204 || !cookie) {
    throw new Error(`ログインできません: ${String(response.status)}`);
  }
  return cookie;
}

type SystemJob = 'system_auth.password_link' | 'system_auth.password_changed';

/** 対象者の、最後に登録された job を、worker と同じ処理で 1 回実行して、送ったメールを返す */
export async function runSystemJob(
  cluster: TestCluster,
  name: SystemJob,
  systemAdminId: string,
  now: Date,
) {
  const rows = await jobRows(await controlOps(cluster), name);
  const job = rows.findLast((row) => row.data?.data?.['systemAdminId'] === systemAdminId);
  const handler = authControlJobs.find((candidate) => candidate.job.name === name);
  if (!job || !handler) throw new Error(`job がありません: ${name}`);
  const ctx = Object.freeze({
    ...createPublicContext({ now, log: silentLog }),
    control: cluster.control,
  });
  const { mailer, sent } = createTestMailer();
  await runControlJob(handler, ctx, job.data?.data, {
    mailer,
    events: createTestEvents().events,
    signal: new AbortController().signal,
  });
  return sent;
}

export const systemTokenIn = (text: string) => {
  const token = /\/system\/password\/set#token=([A-Za-z0-9_-]{43})\s/.exec(text)?.[1];
  if (!token) throw new Error('メールにリンクがありません');
  return token;
};
