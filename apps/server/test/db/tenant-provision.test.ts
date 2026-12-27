// ops の provision(最初の管理者の登録)と、招待の再送を確かめる
import { randomBytes } from 'node:crypto';
import type { CreateTenantInput } from '@groupware-lab/contract/tenant';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { controlJobs } from '../../src/entry/jobs.ts';
import { authTenantJobs } from '../../src/platform/auth/index.ts';
import { tenantDatabaseName } from '../../src/platform/db/internal.ts';
import { tryWithProvisionLock, withLock } from '../../src/platform/ops/connect.ts';
import {
  inviteTenantAdmin,
  provisionPendingTenants,
  provisionTenant,
} from '../../src/platform/ops/index.ts';
import { opsPasswordName, tenantPasswordName } from '../../src/platform/secrets/index.ts';
import { addUser, createAuthFixture, fakeHasher, type AuthFixture } from '../support/auth.ts';
import { createTestCluster, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { captureLog } from '../support/context.ts';
import { messageOf } from '../support/errors.ts';
import { jobRows } from '../support/jobs.ts';
import {
  errorCode,
  NEW_PASSWORD,
  passwordHandlers,
  runPasswordJob,
  setRequest,
  tokenIn,
} from '../support/password.ts';
import { controlRows, createViaApi, systemActor, tenantInput } from '../support/tenants.ts';

/** lock を待っている接続の数 */
const waitingSessions = `SELECT count(DISTINCT l.pid)::int AS count FROM pg_locks l
  JOIN pg_stat_activity a ON a.pid = l.pid
  WHERE NOT l.granted AND a.datname = current_database()`;

let cluster: TestCluster;
let fixture: AuthFixture;
let cookie: string;
const { hasher } = fakeHasher();

beforeAll(async () => {
  cluster = await createTestCluster({ tenant: authTenantJobs, control: controlJobs });
  fixture = createAuthFixture(cluster, { hasher });
  ({ cookie } = await systemActor(cluster, fixture, hasher));
});

afterAll(() => cluster.close());

async function create() {
  const input = tenantInput();
  const { id } = await createViaApi(fixture, cookie, input);
  return { id, ...input };
}

type Pending = CreateTenantInput & { id: string };

const tenantRow = async (id: string) =>
  (
    await controlRows(cluster, 'SELECT status, initial_admin, version FROM tenants WHERE id = $1', [
      id,
    ])
  )[0];

const controlLogs = (id: string) =>
  controlRows(
    cluster,
    `SELECT action, actor_type FROM control_audit_logs WHERE target_id = $1 ORDER BY id`,
    [id],
  );

const tenantOps = (id: string) => cluster.ops(tenantDatabaseName(id));
const inTenant = async (id: string, statement: string) =>
  (await (await tenantOps(id)).query<Record<string, unknown>>(statement)).rows;

const registered = async (id: string) => ({
  users: await inTenant(id, 'SELECT login_id, display_name, email FROM users'),
  roles: await inTenant(id, 'SELECT role FROM user_roles'),
  logs: await inTenant(id, 'SELECT action, actor_type, detail FROM audit_logs ORDER BY id'),
  jobs: (await jobRows(await tenantOps(id), 'auth.password_link')).length,
});

const nothing = { users: [], roles: [], logs: [], jobs: 0 };

const ops = { actor_type: 'ops' };

const expected = ({ initialAdmin: { loginId, displayName, email } }: Pending) => ({
  users: [{ login_id: loginId, display_name: displayName, email }],
  roles: [{ role: 'tenant_admin' }],
  logs: [
    { action: 'user.created', ...ops, detail: { loginId, displayName, email } },
    {
      action: 'user.role_changed',
      ...ops,
      detail: { roles: { before: [], after: ['tenant_admin'] } },
    },
  ],
  jobs: 1,
});

async function expectProvisioned(tenant: Pending) {
  expect(await tenantRow(tenant.id)).toEqual({
    status: 'active',
    initial_admin: null,
    version: 2,
  });
  expect(await registered(tenant.id)).toEqual(expected(tenant));
  expect(await controlLogs(tenant.id)).toEqual([
    { action: 'tenant.created', actor_type: 'system_admin' },
    { action: 'tenant.provisioned', ...ops },
  ]);
}

/** 登録されている招待の job を、worker と同じ処理で実行して、送ったメールを返す */
async function sendInvitation(id: string) {
  const job = (await jobRows(await tenantOps(id), 'auth.password_link')).at(-1);
  const tenant = { id } as TestTenant;
  return runPasswordJob(
    cluster,
    tenant,
    passwordHandlers.linkHandler,
    job?.data?.data,
    fixture.clock.now,
  );
}

describe('provision', () => {
  it('招待のメールから、テナント管理者としてログインできる', async () => {
    const tenant = await create();
    const { loginId, email } = tenant.initialAdmin;

    await expect(provisionTenant(cluster.env, tenant.id)).resolves.toBe('provisioned');

    await expectProvisioned(tenant);
    const sent = await sendInvitation(tenant.id);
    expect(sent[0]).toMatchObject({ to: email, subject: 'パスワードの設定のご案内' });
    expect(sent[0]?.text).toContain(`ログイン ID: ${loginId}\n`);
    const token = tokenIn(sent[0]?.text ?? '');
    expect((await setRequest(fixture, tenant.code, token)).status).toBe(204);
    const session = await fixture.signIn({
      id: '',
      tenantCode: tenant.code,
      loginId,
      password: NEW_PASSWORD,
    });
    const me = await fixture.send('GET', '/api/me', { cookie: session });
    expect(await me.json()).toMatchObject({
      user: { loginId },
      permissions: expect.arrayContaining(['user.manage', 'audit.read']) as unknown,
    });
  });

  it('DB の作成の後で失敗しても、再実行で完了する', async () => {
    const tenant = await create();
    const database = tenantDatabaseName(tenant.id);
    /** migration と検査が終わっているか */
    const ready = async () => {
      try {
        const result = await (
          await cluster.ops(database)
        ).query('SELECT FROM tenant_info WHERE schema_version IS NOT NULL');
        return result.rowCount === 1;
      } catch {
        return false;
      }
    };
    const { secrets } = cluster.env;
    let opsPassword = '';
    const failing = {
      ...secrets,
      get: async (name: string) => {
        if (name !== opsPasswordName) return secrets.get(name);
        opsPassword ||= (await secrets.get(name)) ?? '';
        // DB の準備の後に ops の password を読むのは、管理者の登録
        if (await ready()) throw new Error('失敗させる');
        return secrets.get(name);
      },
    };
    // 確認に使う接続は、先に作れるようにする
    await cluster.ops(cluster.env.names.controlDatabase);

    await expect(provisionTenant({ ...cluster.env, secrets: failing }, tenant.id)).rejects.toThrow(
      '失敗させる',
    );

    expect(await ready()).toBe(true);
    expect(await tenantRow(tenant.id)).toMatchObject({ status: 'provisioning' });
    expect(await registered(tenant.id)).toEqual(nothing);
    await expect(provisionTenant(cluster.env, tenant.id)).resolves.toBe('provisioned');
    await expectProvisioned(tenant);
  });

  it('管理者の登録の途中で失敗すると、登録は残らず、再実行で完了する', async () => {
    const tenant = await create();
    // 先に DB だけを作る
    await controlRows(cluster, 'UPDATE tenants SET initial_admin = NULL WHERE id = $1', [
      tenant.id,
    ]);
    await provisionTenant(cluster.env, tenant.id);
    await controlRows(
      cluster,
      `UPDATE tenants SET status = 'provisioning', initial_admin = $2, version = 1 WHERE id = $1`,
      [tenant.id, tenant.initialAdmin],
    );
    await controlRows(
      cluster,
      `DELETE FROM control_audit_logs WHERE target_id = $1 AND action = 'tenant.provisioned'`,
      [tenant.id],
    );
    const database = await tenantOps(tenant.id);
    await database.query(
      `ALTER TABLE audit_logs ADD CONSTRAINT audit_logs_test_ck
       CHECK (action <> 'user.role_changed') NOT VALID`,
    );

    await expect(provisionTenant(cluster.env, tenant.id)).rejects.toThrow();

    expect(await tenantRow(tenant.id)).toMatchObject({ status: 'provisioning' });
    expect(await registered(tenant.id)).toEqual(nothing);
    await database.query('ALTER TABLE audit_logs DROP CONSTRAINT audit_logs_test_ck');
    await expect(provisionTenant(cluster.env, tenant.id)).resolves.toBe('provisioned');
    await expectProvisioned(tenant);
  });

  it('利用中にする前で失敗しても、再実行で二重に作らない', async () => {
    const tenant = await create();
    await controlRows(
      cluster,
      `ALTER TABLE control_audit_logs ADD CONSTRAINT control_audit_logs_test_ck
       CHECK (action <> 'tenant.provisioned') NOT VALID`,
    );
    try {
      await expect(provisionTenant(cluster.env, tenant.id)).rejects.toThrow();
    } finally {
      await controlRows(
        cluster,
        'ALTER TABLE control_audit_logs DROP CONSTRAINT control_audit_logs_test_ck',
      );
    }
    expect(await tenantRow(tenant.id)).toEqual({
      status: 'provisioning',
      initial_admin: tenant.initialAdmin,
      version: 1,
    });
    expect(await registered(tenant.id)).toEqual(expected(tenant));

    await expect(provisionTenant(cluster.env, tenant.id)).resolves.toBe('provisioned');

    await expectProvisioned(tenant);
  });

  it('同時に 2 つ実行しても、二重に作らない', async () => {
    const tenant = await create();

    const results = await Promise.all([
      provisionTenant(cluster.env, tenant.id),
      provisionTenant(cluster.env, tenant.id),
    ]);

    expect(results.sort()).toEqual(['provisioned', 'skipped']);
    await expectProvisioned(tenant);
  });

  it('ユーザーのいるテナントを作成待ちに戻しても、管理者を足さない', async () => {
    const tenant = await create();
    await provisionTenant(cluster.env, tenant.id);
    const marker = `leak-${randomBytes(6).toString('hex')}`;
    const other = { displayName: marker, loginId: marker, email: `${marker}@test.example` };
    // 登録の後に、initial_admin のログイン ID が変わった場合も同じ
    await controlRows(
      cluster,
      `UPDATE tenants SET status = 'provisioning', initial_admin = $2 WHERE id = $1`,
      [tenant.id, other],
    );
    const state = async () => ({
      row: await tenantRow(tenant.id),
      tenant: await registered(tenant.id),
      control: await controlLogs(tenant.id),
    });
    const before = await state();
    const log = captureLog();

    const result = await provisionPendingTenants({ ...cluster.env, log: log.log });

    const failure = result.failed.find(({ tenantId }) => tenantId === tenant.id);
    expect((failure?.error as Error).message).toBe(
      'ユーザーのいるテナントには、最初の管理者を登録できません',
    );
    expect((failure?.error as Error).cause).toBeUndefined();
    expect(log.lines.join()).not.toContain(marker);
    expect(await state()).toEqual(before);
    await controlRows(cluster, 'DELETE FROM control_audit_logs WHERE target_id = $1', [tenant.id]);
    await controlRows(cluster, 'DELETE FROM tenants WHERE id = $1', [tenant.id]);
  });

  it('不正な initial_admin は DB を作らずに失敗し、ほかは続ける。値は出さない', async () => {
    const bad = await create();
    const good = await create();
    const secret = `leak-${randomBytes(6).toString('hex')}`;
    await controlRows(cluster, 'UPDATE tenants SET initial_admin = $2 WHERE id = $1', [
      bad.id,
      { displayName: secret, loginId: `${secret} x`, email: secret, [secret]: secret },
    ]);
    const log = captureLog();

    const result = await provisionPendingTenants({ ...cluster.env, log: log.log });

    expect(result.provisioned).toContain(good.id);
    expect(result.failed.map((failure) => failure.tenantId)).toEqual([bad.id]);
    const [failure] = result.failed;
    expect((failure?.error as Error).message).toBe('最初の管理者の情報の形式が正しくありません');
    expect((failure?.error as Error).cause).toBeUndefined();
    expect(log.lines.join()).not.toContain(secret);
    expect(await tenantRow(bad.id)).toMatchObject({ status: 'provisioning' });
    expect(
      await controlRows(cluster, 'SELECT FROM pg_database WHERE datname = $1', [
        tenantDatabaseName(bad.id),
      ]),
    ).toEqual([]);
    await controlRows(cluster, 'DELETE FROM tenants WHERE id = $1', [bad.id]);
  });
});

describe('tenant-admin-invite', () => {
  let tenant: Pending;

  beforeAll(async () => {
    tenant = await create();
    await provisionTenant(cluster.env, tenant.id);
  });

  const invite = (loginId: string, code = tenant.code) =>
    inviteTenantAdmin(cluster.env, { code, loginId });
  const state = async () => ({
    tenant: await registered(tenant.id),
    control: await controlLogs(tenant.id),
  });
  const newUser = async (options: Parameters<typeof addUser>[1]) =>
    addUser({ ...tenant, ops: await tenantOps(tenant.id) } as unknown as TestTenant, {
      hasher,
      ...options,
    });

  it('招待中なら初回の、パスワードがあれば再設定のメールを送る', async () => {
    const { loginId } = tenant.initialAdmin;
    const before = await state();

    const { tenantId, userId } = await invite(loginId.toUpperCase(), tenant.code.toUpperCase());

    expect(tenantId).toBe(tenant.id);
    const after = await state();
    expect(after.tenant.jobs).toBe(before.tenant.jobs + 1);
    expect(after.tenant.logs.at(-1)).toEqual({
      action: 'auth.password_link_requested',
      ...ops,
      detail: {},
    });
    expect(after.control.at(-1)).toEqual({ action: 'tenant.admin_link_requested', ...ops });
    const recorded = await controlRows(
      cluster,
      `SELECT * FROM control_audit_logs WHERE action = 'tenant.admin_link_requested'`,
    );
    expect(JSON.stringify(recorded)).not.toContain(userId);
    expect((await sendInvitation(tenant.id))[0]?.text).toContain(`ログイン ID: ${loginId}`);

    const admin = await newUser({ roles: ['tenant_admin'] });
    await invite(admin.loginId);
    const sent = await sendInvitation(tenant.id);
    expect(sent[0]?.subject).toBe('パスワードの再設定のご案内');
    expect(sent[0]?.text).not.toContain(admin.loginId);
    expect(sent[0]?.text).not.toContain('ログイン ID');
  });

  it('送れない対象は error で、何も変わらない。値を含まない', async () => {
    const member = await newUser({});
    const disabled = await newUser({ roles: ['tenant_admin'], disabled: true });
    const pending = await create();
    const suspended = await create();
    await provisionTenant(cluster.env, suspended.id);
    await controlRows(cluster, `UPDATE tenants SET status = 'suspended' WHERE id = $1`, [
      suspended.id,
    ]);
    const before = await state();

    for (const [code, loginId, message] of [
      ['no-such-tenant', member.loginId, 'テナントがありません'],
      [pending.code, pending.initialAdmin.loginId, '利用中のテナントではありません'],
      [suspended.code, suspended.initialAdmin.loginId, '利用中のテナントではありません'],
      [tenant.code, 'no-such-user', 'ユーザーがいません'],
      [tenant.code, member.loginId, 'テナント管理者ではありません'],
      [tenant.code, disabled.loginId, '無効なユーザーです'],
      ['bad code', member.loginId, 'テナントコードの形式が正しくありません'],
      [tenant.code, 'bad id', 'ログイン ID の形式が正しくありません'],
    ] as const) {
      expect(await messageOf(invite(loginId, code))).toBe(message);
    }

    expect(await state()).toEqual(before);
    for (const other of [pending, suspended]) {
      expect(await controlLogs(other.id)).not.toContainEqual(
        expect.objectContaining({ action: 'tenant.admin_link_requested' }),
      );
    }
  });
});

describe('tenant-admin-invite の宛先の訂正', () => {
  const NEW_EMAIL = 'corrected@test.example';

  async function provisioned() {
    const tenant = await create();
    await provisionTenant(cluster.env, tenant.id);
    return tenant;
  }

  const invite = (tenant: Pending, email: string) =>
    inviteTenantAdmin(cluster.env, {
      code: tenant.code,
      loginId: tenant.initialAdmin.loginId,
      email,
    });

  const state = async (tenant: Pending) => ({
    tenant: await registered(tenant.id),
    control: await controlLogs(tenant.id),
    tokens: await inTenant(tenant.id, 'SELECT user_id, expires_at FROM user_tokens'),
    versions: await inTenant(tenant.id, 'SELECT version, updated_at FROM users ORDER BY id'),
  });

  const userOps = async (tenant: Pending) =>
    ({ ...tenant, ops: await tenantOps(tenant.id) }) as unknown as TestTenant;

  it('前のリンクをすぐに無効にし、待っていた招待も新しい宛先に届く', async () => {
    const tenant = await provisioned();
    const oldToken = tokenIn((await sendInvitation(tenant.id))[0]?.text ?? '');
    // まだ実行していない招待
    await inviteTenantAdmin(cluster.env, {
      code: tenant.code,
      loginId: tenant.initialAdmin.loginId,
    });
    const waiting = (await jobRows(await tenantOps(tenant.id), 'auth.password_link')).at(-1);

    const { userId } = await invite(tenant, ` ${NEW_EMAIL} `);

    const rejected = await setRequest(fixture, tenant.code, oldToken);
    expect([rejected.status, await errorCode(rejected)]).toEqual([409, 'password_link_invalid']);
    expect(await inTenant(tenant.id, 'SELECT email, version FROM users')).toEqual([
      { email: NEW_EMAIL, version: 2 },
    ]);
    expect((await registered(tenant.id)).logs.slice(-2)).toEqual([
      {
        action: 'user.email_corrected',
        ...ops,
        detail: { email: { before: tenant.initialAdmin.email, after: NEW_EMAIL } },
      },
      { action: 'auth.password_link_requested', ...ops, detail: {} },
    ]);
    const control = await controlRows(
      cluster,
      'SELECT * FROM control_audit_logs WHERE target_id = $1',
      [tenant.id],
    );
    expect(JSON.stringify(control)).not.toContain(NEW_EMAIL);
    expect(waiting?.data?.data).toEqual({ userId });
    const sent = await runPasswordJob(
      cluster,
      { id: tenant.id } as TestTenant,
      passwordHandlers.linkHandler,
      waiting?.data?.data,
      fixture.clock.now,
    );
    expect(sent[0]?.to).toBe(NEW_EMAIL);
    const latest = await sendInvitation(tenant.id);
    expect(latest[0]?.to).toBe(NEW_EMAIL);
    const token = tokenIn(latest[0]?.text ?? '');
    expect((await setRequest(fixture, tenant.code, token)).status).toBe(204);
  });

  it.each(['本人', 'ほかの人'])(
    '%sがパスワードを設定していれば error で、何も変わらない',
    async (who) => {
      const tenant = await provisioned();
      if (who === '本人') {
        const token = tokenIn((await sendInvitation(tenant.id))[0]?.text ?? '');
        expect((await setRequest(fixture, tenant.code, token)).status).toBe(204);
      } else {
        await addUser(await userOps(tenant), { hasher });
      }
      const before = await state(tenant);

      expect(await messageOf(invite(tenant, NEW_EMAIL))).toBe(
        '利用を始めたテナントのメールアドレスは変えられません',
      );

      expect(await state(tenant)).toEqual(before);
    },
  );

  it('不正な形式は、値を含まない error で、何も変わらない', async () => {
    const tenant = await provisioned();
    const before = await state(tenant);

    for (const email of ['', 'not-an-address', 'a@test.example,b@test.example']) {
      expect(await messageOf(invite(tenant, email))).toBe('メールアドレスの形式が正しくありません');
    }

    expect(await state(tenant)).toEqual(before);
  });

  it('パスワードの設定が先に行を lock すると、訂正は error になる', async () => {
    const tenant = await provisioned();
    const token = tokenIn((await sendInvitation(tenant.id))[0]?.text ?? '');
    const holder = await cluster.connect({
      user: cluster.env.names.opsUser,
      password: (await cluster.env.secrets.get(opsPasswordName)) ?? '',
      database: tenantDatabaseName(tenant.id),
    });
    const waiters = async (count: number) =>
      expect
        .poll(async () => (await inTenant(tenant.id, waitingSessions))[0]?.['count'], {
          timeout: 4_000,
        })
        .toBe(count);
    // 設定は、users の行を lock した後、hash の書き込みで待つ
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE user_credentials IN EXCLUSIVE MODE');
    let setting: Promise<Response>;
    let correcting: Promise<string>;
    try {
      setting = setRequest(fixture, tenant.code, token);
      await waiters(1);
      correcting = messageOf(invite(tenant, NEW_EMAIL));
      await waiters(2);
    } finally {
      await holder.query('COMMIT');
    }

    expect((await setting).status).toBe(204);
    expect(await correcting).toBe('利用を始めたテナントのメールアドレスは変えられません');
    expect(await inTenant(tenant.id, 'SELECT email FROM users')).toEqual([
      { email: tenant.initialAdmin.email },
    ]);
  });
});

describe('provision の同時実行', () => {
  const control = () => cluster.ops(cluster.env.names.controlDatabase);
  /** 共通の接続とは別の session で lock を持つ */
  const holder = async () =>
    cluster.connect({
      user: cluster.env.names.opsUser,
      password: (await cluster.env.secrets.get(opsPasswordName)) ?? '',
      database: cluster.env.names.controlDatabase,
    });

  it('実行中の provision があれば、何もせずに終わる', async () => {
    const tenant = await create();

    const second = await tryWithProvisionLock(await holder(), () =>
      provisionPendingTenants(cluster.env),
    );

    expect(second?.value).toEqual({ busy: true, provisioned: [], failed: [] });
    expect(await tenantRow(tenant.id)).toMatchObject({ status: 'provisioning' });
    // lock が外れた後は処理する
    const next = await provisionPendingTenants(cluster.env);
    expect(next).toMatchObject({ busy: false, failed: [] });
    expect(next.provisioned).toContain(tenant.id);
  });

  it('実行中に登録されたテナントも、同じ回で処理する', async () => {
    const first = await create();
    const client = await control();
    const waiting = async () =>
      (await client.query<{ count: number }>(waitingSessions)).rows[0]?.count;

    // 1 件目の処理を lock で待たせる間に、2 件目を登録する
    const { run, second } = await withLock(await holder(), async () => {
      const running = provisionPendingTenants(cluster.env);
      await expect.poll(waiting, { timeout: 4_000 }).toBe(1);
      return { run: running, second: await create() };
    });
    const result = await run;

    expect(result.failed).toEqual([]);
    expect(result.provisioned).toEqual([first.id, second.id]);
  });

  it('途中で例外になっても、それまでの結果は log に出ている', async () => {
    const tenant = await create();
    const client = await holder();
    const log = captureLog();
    const { secrets } = cluster.env;
    // 作成の途中で、provision の lock を持つ接続を切る。次の一覧の読み直しが失敗する
    const env = {
      ...cluster.env,
      log: log.log,
      secrets: {
        get: async (name: string) => {
          if (name === tenantPasswordName(tenant.id)) {
            await client.query(
              `SELECT pg_terminate_backend(pid, 5000) FROM pg_locks
               WHERE locktype = 'advisory' AND granted
                 AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
                 AND objid = (hashtext('groupware-lab:ops:provision')::bigint & 4294967295)::oid`,
            );
          }
          return secrets.get(name);
        },
        create: (name: string, value: string) => secrets.create(name, value),
      },
    };

    await expect(provisionPendingTenants(env)).rejects.toThrow();

    expect(log.entries()).toContainEqual(
      expect.objectContaining({ event: 'tenant_provisioned', tenantId: tenant.id }),
    );
  });
});
