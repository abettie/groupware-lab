// ユーザーの管理のテストの共通部品
import { randomUUID } from 'node:crypto';
import type { UserOutput } from '@groupware-lab/contract/user';
import { authTenantJobs } from '../../src/platform/auth/index.ts';
import { userAdminJobs } from '../../src/features/user-admin/jobs.ts';
import { addUser, type AuthFixture, type TestUser } from './auth.ts';
import type { TestCluster, TestTenant } from './cluster.ts';
import { jobRows } from './jobs.ts';
import { runPasswordJob } from './password.ts';
import type { PasswordHasher } from '../../src/platform/auth/password-hasher.ts';

export type Admin = TestUser & { cookie: string };

export async function signedIn(
  fixture: AuthFixture,
  tenant: TestTenant,
  hasher: PasswordHasher,
  options: Parameters<typeof addUser>[1] = {},
): Promise<Admin> {
  const user = await addUser(tenant, { hasher, ...options });
  return { ...user, cookie: await fixture.signIn(user) };
}

export const newUserInput = () => {
  const loginId = `n-${randomUUID()}`;
  return { loginId, displayName: `name ${loginId}`, email: `${loginId}@test.example` };
};

export function userApi(fixture: AuthFixture, actor: () => Admin) {
  const send = (method: string, path: string, body?: unknown, by = actor()) =>
    fixture.send(method, path, { cookie: by.cookie, body });
  return {
    send,
    create: (body: unknown, by?: Admin) => send('POST', '/api/users', body, by),
    update: (id: string, body: unknown, by?: Admin) => send('PATCH', `/api/users/${id}`, body, by),
    disable: (id: string, version: number, by?: Admin) =>
      send('POST', `/api/users/${id}/disable`, { version }, by),
    enable: (id: string, version: number, by?: Admin) =>
      send('POST', `/api/users/${id}/enable`, { version }, by),
    sendLink: (id: string, by?: Admin) =>
      send('POST', `/api/users/${id}/password-link`, undefined, by),
  };
}

export const userOf = async (response: Response) => {
  if (!response.ok) throw new Error(`失敗しました: ${String(response.status)}`);
  return (await response.json()) as UserOutput;
};

/** 登録されている job のうち、data が条件に合うもの */
export async function queued(tenant: TestTenant, name: string, data: Record<string, unknown> = {}) {
  const rows = await jobRows(tenant.ops, name);
  return rows
    .map((row) => row.data?.data ?? {})
    .filter((value) => Object.entries(data).every(([key, expected]) => value[key] === expected));
}

const [resetHandler, linkHandler] = authTenantJobs;

/** 招待と送信の job を、worker と同じ処理で実行する */
export const runLinkJob = (cluster: TestCluster, tenant: TestTenant, userId: string, now: Date) =>
  runPasswordJob(cluster, tenant, linkHandler, { userId }, now);

export const runResetJob = (cluster: TestCluster, tenant: TestTenant, loginId: string, now: Date) =>
  runPasswordJob(cluster, tenant, resetHandler, { loginId }, now);

/** 対象の人の、前の宛先への通知の job をすべて実行する */
export async function runNoticeJobs(
  cluster: TestCluster,
  tenant: TestTenant,
  userId: string,
  now: Date,
) {
  const logs = await tenant.ops.query<{ id: string }>(
    `SELECT id FROM audit_logs WHERE action = 'user.email_changed' AND target_id = $1 ORDER BY id`,
    [userId],
  );
  const ids = new Set<unknown>(logs.rows.map((row) => row.id));
  const jobs = await queued(tenant, 'user_admin.notify_previous_email');
  const sent = [];
  for (const data of jobs.filter((job) => ids.has(job.auditLogId))) {
    sent.push(...(await runPasswordJob(cluster, tenant, userAdminJobs[0], data, now)));
  }
  return sent;
}
