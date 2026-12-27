// テナントの停止と再開が、すべての機能に効くことを確かめる
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tenantJobs } from '../../src/entry/jobs.ts';
import { apiRoutes } from '../../src/entry/routes.ts';
import { authControlJobs, requestPasswordLink } from '../../src/platform/auth/index.ts';
import { inviteTenantAdmin } from '../../src/platform/ops/index.ts';
import { opsPasswordName } from '../../src/platform/secrets/index.ts';
import { storageRoutes } from '../../src/platform/storage/index.ts';
import {
  attachFiles,
  completeUpload,
  createDownloadUrl,
  createPartUrls,
  startUpload,
} from '../../src/platform/storage/service.ts';
import { withUser } from '../../src/platform/tenant/index.ts';
import { addUser, fakeHasher, type AuthFixture, type TestUser } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { unavailableReason } from '../support/errors.ts';
import { snapshot } from '../support/isolation.ts';
import { createTestMailer, jobRows, startTestWorker, waitFor } from '../support/jobs.ts';
import { testObjectStore } from '../support/object-store.ts';
import {
  errorCode,
  issueToken,
  passwordFixture,
  setRequest,
  tokenIn,
} from '../support/password.ts';
import { changeStatus, systemActor } from '../support/tenants.ts';

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let fixture: AuthFixture;
const { hasher } = fakeHasher();

beforeAll(async () => {
  const created = await createTestTenants(2, { tenant: tenantJobs, control: authControlJobs });
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  fixture = passwordFixture(cluster, { hasher });
});

afterAll(() => cluster.close());

const user = (tenant: TestTenant, options: Parameters<typeof addUser>[1] = {}) =>
  addUser(tenant, { hasher, ...options });

async function userContext(tenant: TestTenant, { id }: TestUser) {
  return withUser(await tenant.open(), { id, permissions: new Set() });
}

/** 添付済みのファイルと、送信中のファイル(part は送ってある) */
async function prepareFiles(tenant: TestTenant, owner: TestUser) {
  const ctx = await userContext(tenant, owner);
  const upload = async () => {
    const fileName = `f-${randomUUID()}.txt`;
    const { fileId } = await startUpload(ctx, { purpose: 'bbs', fileName, size: 5 });
    const { parts } = await createPartUrls(ctx, fileId, [1]);
    for (const { url } of parts) testObjectStore.put(url);
    return fileId;
  };
  const attached = await upload();
  await completeUpload(ctx, attached);
  await ctx.db.transaction((tx) => attachFiles(ctx, tx, { purpose: 'bbs', fileIds: [attached] }));
  return { attached, uploading: await upload() };
}

/** 招待中の人を作り、招待のメールの job を待たせる */
async function addPendingInvitation(tenant: TestTenant) {
  const invited = await user(tenant, { invited: true });
  const ctx = await tenant.open();
  await ctx.db.transaction((tx) => requestPasswordLink(ctx, tx, invited.id));
  return invited;
}

const jobStateOf = async (tenant: TestTenant, userId: string) =>
  (await jobRows(tenant.ops, 'auth.password_link')).find(
    (job) => job.data?.data?.['userId'] === userId,
  )?.state;

describe('テナントの停止と再開', () => {
  it('停止中はすべて使えず、再開すると期限内の session、リンク、job が元どおり使える', async () => {
    const system = await systemActor(cluster, fixture, hasher);
    const member = await user(a, { roles: ['tenant_admin'] });
    const other = await user(b);
    const session = await fixture.signIn(member);
    const otherSession = await fixture.signIn(other);
    const invited = await user(a, { invited: true });
    const token = await issueToken(cluster, a, invited, fixture.clock.now);
    const waiting = await addPendingInvitation(a);
    const files = await prepareFiles(a, member);
    const status = async (operation: 'suspend' | 'resume', version: number) =>
      (await changeStatus(fixture, system.cookie, operation, a.id, version)).status;
    const me = async (cookie: string) => (await fixture.send('GET', '/api/me', { cookie })).status;
    expect(await me(session)).toBe(200);

    expect(await status('suspend', 2)).toBe(200);
    const before = await snapshot(a.ops);

    expect((await fixture.login(member)).status).toBe(401);
    const protectedRoutes = apiRoutes.filter(
      ({ access }) => access !== 'public' && access !== 'system_admin',
    );
    expect(protectedRoutes.length).toBeGreaterThanOrEqual(storageRoutes.length + 1);
    for (const { method, path } of protectedRoutes) {
      const response = await fixture.send(
        method.toUpperCase(),
        path.replace(/:[^/]+/g, files.uploading),
        { cookie: session, ...(method !== 'get' && { body: {} }) },
      );
      expect([method, path, response.status, await errorCode(response)]).toEqual([
        method,
        path,
        401,
        'unauthenticated',
      ]);
    }
    const set = await setRequest(fixture, a.code, token);
    expect([set.status, await errorCode(set)]).toEqual([409, 'password_link_invalid']);
    const forgot = await fixture.send('POST', '/api/auth/password/forgot', {
      body: { tenantCode: a.code, loginId: member.loginId },
    });
    expect(forgot.status).toBe(202);
    // ファイルの取得の URL は、context を作れないので発行できない
    expect(await unavailableReason(a.open())).toBe('suspended');
    expect(await jobRows(a.ops, 'auth.password_reset')).toEqual([]);

    // 別のテナントは影響を受けない
    expect(await me(otherSession)).toBe(200);
    const { mailer, sent } = createTestMailer();
    const worker = startTestWorker(cluster, { tenantJobs, controlJobs: authControlJobs, mailer });
    try {
      const otherWaiting = await addPendingInvitation(b);
      await waitFor(
        '別のテナントの job の完了',
        async () => (await jobStateOf(b, otherWaiting.id)) === 'completed',
      );
      expect(await jobStateOf(a, waiting.id)).toBe('created');
      expect(sent.map((message) => message.to)).toEqual([`${otherWaiting.loginId}@test.example`]);
      expect(await snapshot(a.ops)).toBe(before);

      expect(await status('resume', 3)).toBe(200);

      await waitFor(
        '待っていた job の完了',
        async () => (await jobStateOf(a, waiting.id)) === 'completed',
      );
      expect(sent.map((message) => message.to)).toContain(`${waiting.loginId}@test.example`);
    } finally {
      await worker.stop();
    }

    expect(await me(session)).toBe(200);
    expect((await setRequest(fixture, a.code, token)).status).toBe(204);
    const ctx = await userContext(a, member);
    const download = await createDownloadUrl(ctx, { purpose: 'bbs', fileId: files.attached });
    expect(download.url).toContain(`tenants/${a.id}/files/${files.attached}`);
    const completed = await fixture.send('POST', `/api/uploads/${files.uploading}/complete`, {
      cookie: session,
    });
    expect(completed.status).toBe(200);
  });
});

describe('招待の再送と停止の競合', () => {
  it('確かめた後に停止されると、再開するまで送らず、再開すると新しいリンクが 1 通届く', async () => {
    const tenant = await cluster.addTenant();
    const system = await systemActor(cluster, fixture, hasher);
    const admin = await user(tenant, { invited: true, roles: ['tenant_admin'] });
    const { mailer, sent } = createTestMailer();
    const mails = () => sent.filter((message) => message.to === `${admin.loginId}@test.example`);
    const invite = () =>
      inviteTenantAdmin(cluster.env, { code: tenant.code, loginId: admin.loginId });
    const jobs = async () =>
      (await jobRows(tenant.ops, 'auth.password_link')).map((job) => job.state);
    const set = async (token: string) => {
      const response = await setRequest(fixture, tenant.code, token);
      return response.status === 204 ? 204 : errorCode(response);
    };
    const worker = startTestWorker(cluster, { tenantJobs, controlJobs: authControlJobs, mailer });
    let oldToken: string;
    try {
      await invite();
      await waitFor('最初の招待', () => mails().length === 1);
      await waitFor('job の完了', async () => (await jobs()).join() === 'completed');
      oldToken = tokenIn(mails()[0]?.text ?? '');

      const holder = await cluster.connect({
        user: cluster.env.names.opsUser,
        password: (await cluster.env.secrets.get(opsPasswordName)) ?? '',
        database: tenant.database,
      });
      // 再送は、利用中であることを確かめた後、users の行の lock で待つ
      await holder.query('BEGIN');
      await holder.query('SELECT FROM users WHERE id = $1 FOR UPDATE', [admin.id]);
      let inviting: ReturnType<typeof invite>;
      try {
        inviting = invite();
        await expect
          .poll(
            async () => {
              const result = await tenant.ops.query<{ count: number }>(
                `SELECT count(DISTINCT l.pid)::int AS count FROM pg_locks l
                 JOIN pg_stat_activity a ON a.pid = l.pid
                 WHERE NOT l.granted AND a.datname = current_database()`,
              );
              return result.rows[0]?.count;
            },
            { timeout: 4_000 },
          )
          .toBe(1);
        const suspended = await changeStatus(fixture, system.cookie, 'suspend', tenant.id, 2);
        expect(suspended.status).toBe(200);
      } finally {
        await holder.query('COMMIT');
      }
      await inviting;

      // worker が回っていることを、別のテナントの job で確かめる
      const other = await addPendingInvitation(b);
      await waitFor(
        '別のテナントの job の完了',
        async () => (await jobStateOf(b, other.id)) === 'completed',
      );
      expect(await jobs()).toEqual(['completed', 'created']);
      expect(mails()).toHaveLength(1);
      expect(await set(oldToken)).toBe('password_link_invalid');

      const resumed = await changeStatus(fixture, system.cookie, 'resume', tenant.id, 3);
      expect(resumed.status).toBe(200);
      await waitFor('job の完了', async () => (await jobs()).join() === 'completed,completed');
      await waitFor('招待の送信', () => mails().length === 2);
    } finally {
      await worker.stop();
    }

    expect(mails()).toHaveLength(2);
    const newToken = tokenIn(mails()[1]?.text ?? '');
    expect(await set(oldToken)).toBe('password_link_invalid');
    expect(await set(newToken)).toBe(204);
  });
});
