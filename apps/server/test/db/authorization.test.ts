// ロールによる認可と、ロールを置き換える API を、本物の DB と createApp + createAuth で確かめる
import { randomUUID } from 'node:crypto';
import type { AssignableRole, Permission } from '@groupware-lab/contract/common/permission';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiRoutes } from '../../src/entry/routes.ts';
import { tenantAppUser } from '../../src/platform/db/internal.ts';
import { defineRoute, type AnyRoute } from '../../src/platform/http/define-route.ts';
import { opsPasswordName, tenantPasswordName } from '../../src/platform/secrets/index.ts';
import { addUser, createAuthFixture, fakeHasher, type AuthFixture } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { codeOf } from '../support/errors.ts';
import { snapshot } from '../support/isolation.ts';

/** auth-and-permissions.md 5.2 の表を手で書いたもの。実装の表からは作らない */
const memberPermissions: Permission[] = [
  'schedule.use',
  'facility.use',
  'poll.use',
  'bbs.use',
  'announcement.use',
  'message.use',
  'circular.use',
  'file.use',
  'contact.use',
  'survey.use',
  'attendance.use',
  'directory.use',
];
const announcerPermissions: Permission[] = [...memberPermissions, 'announcement.publish'];
const adminPermissions: Permission[] = [
  ...announcerPermissions,
  'facility.manage',
  'user.manage',
  'organization.manage',
  'audit.read',
];
const roleSets: { name: string; roles: AssignableRole[]; allowed: readonly Permission[] }[] = [
  { name: 'なし', roles: [], allowed: memberPermissions },
  { name: 'announcer', roles: ['announcer'], allowed: announcerPermissions },
  { name: 'tenant_admin', roles: ['tenant_admin'], allowed: adminPermissions },
  { name: '両方', roles: ['announcer', 'tenant_admin'], allowed: adminPermissions },
];

const Ok = z.object({ ok: z.boolean() });
const permissionPath = (permission: Permission) =>
  `/api/test-permissions/${permission.replace('.', '-')}` as const;
const permissionRoutes = adminPermissions.map((permission) =>
  defineRoute({
    method: 'get',
    path: permissionPath(permission),
    access: { permission },
    response: Ok,
    handler: () => ({ ok: true }),
  }),
);
const systemRoute = defineRoute({
  method: 'get',
  path: '/api/system/test',
  access: 'system_admin',
  response: Ok,
  handler: () => ({ ok: true }),
});
const routes: AnyRoute[] = [...apiRoutes, ...permissionRoutes, systemRoute];

let cluster: TestCluster;
let a: TestTenant;
let b: TestTenant;
let fixture: AuthFixture;
const { hasher } = fakeHasher();

beforeAll(async () => {
  const created = await createTestTenants(2);
  cluster = created;
  [a, b] = created.tenants as [TestTenant, TestTenant];
  fixture = createAuthFixture(cluster, { hasher, routes });
});

afterAll(() => cluster.close());

async function signedIn(assigned: AssignableRole[] = [], tenant = a) {
  const user = await addUser(tenant, { hasher, roles: assigned });
  return { ...user, cookie: await fixture.signIn(user) };
}
type SignedIn = Awaited<ReturnType<typeof signedIn>>;

const get = (path: string, cookie?: string) => fixture.send('GET', path, { cookie });
const statusOf = async (path: string, cookie?: string) => (await get(path, cookie)).status;
const permissionsOfSession = async (cookie: string) =>
  ((await (await get('/api/me', cookie)).json()) as { permissions: Permission[] }).permissions;

const replace = (actor: SignedIn, userId: string, body: unknown) =>
  fixture.send('PUT', `/api/users/${userId}/roles`, { cookie: actor.cookie, body });

const rolesOf = async (userId: string, tenant = a) =>
  (
    await tenant.ops.query<{ role: string }>(
      'SELECT role FROM user_roles WHERE user_id = $1 ORDER BY role',
      [userId],
    )
  ).rows.map((row) => row.role);
const versionOf = async (userId: string) =>
  (await a.ops.query<{ version: number }>('SELECT version FROM users WHERE id = $1', [userId]))
    .rows[0]?.version;
const roleAuditOf = async (userId: string) =>
  (
    await a.ops.query<Record<string, unknown>>(
      `SELECT actor_type, actor_id, target_type, target_id, detail FROM audit_logs
       WHERE action = 'user.role_changed' AND target_id = $1 ORDER BY id`,
      [userId],
    )
  ).rows;

describe('access の permission', () => {
  const sessions = new Map<string, string>();

  beforeAll(async () => {
    for (const { name, roles: assigned } of roleSets) {
      sessions.set(name, (await signedIn(assigned)).cookie);
    }
  });

  it.each(adminPermissions)('%s', async (permission) => {
    for (const { name, allowed } of roleSets) {
      const status = await statusOf(permissionPath(permission), sessions.get(name));

      expect([name, status]).toEqual([name, allowed.includes(permission) ? 200 : 403]);
    }
  });

  it('/api/me は、ロールの権限を返す', async () => {
    for (const { name, allowed } of roleSets) {
      const actual = await permissionsOfSession(sessions.get(name) ?? '');

      expect([name, actual.sort()]).toEqual([name, [...allowed].sort()]);
    }
  });

  it('権限が必要なすべての API は、未ログインで 401、権限がなければ 403', async () => {
    const guarded = apiRoutes.flatMap(({ method, path, access }) =>
      typeof access === 'object' ? [{ method, path, permission: access.permission }] : [],
    );
    expect(guarded.length).toBeGreaterThan(0);

    for (const { method, path, permission } of guarded) {
      const name = `${method} ${path}`;
      const url = path.replace(/:[^/]+/g, () => randomUUID());
      const send = (cookie?: string) => fixture.send(method.toUpperCase(), url, { cookie });
      expect([name, (await send()).status]).toEqual([name, 401]);
      for (const { name: role, allowed } of roleSets) {
        if (allowed.includes(permission)) continue;
        // 本文がなくても、入力の検証より先に拒否する
        expect([name, role, (await send(sessions.get(role))).status]).toEqual([name, role, 403]);
      }
    }
  });

  it('system_admin の API は、テナント管理者の session では 401', async () => {
    expect(await statusOf('/api/system/test', sessions.get('tenant_admin'))).toBe(401);
  });
});

describe('PUT /api/users/:userId/roles', () => {
  const publish = permissionPath('announcement.publish');

  it('付与と取り消しが、対象者の今の session の次の request から効く', async () => {
    const admin = await signedIn(['tenant_admin']);
    const target = await signedIn();
    expect(await statusOf(publish, target.cookie)).toBe(403);

    const granted = await replace(admin, target.id, { roles: ['announcer'], version: 1 });

    expect(granted.status).toBe(200);
    expect(await granted.json()).toEqual({ roles: ['announcer'], version: 2 });
    expect(await statusOf(publish, target.cookie)).toBe(200);
    expect(await permissionsOfSession(target.cookie)).toContain('announcement.publish');

    const revoked = await replace(admin, target.id, { roles: [], version: 2 });

    expect(await revoked.json()).toEqual({ roles: [], version: 3 });
    expect(await statusOf(publish, target.cookie)).toBe(403);
    expect(await permissionsOfSession(target.cookie)).not.toContain('announcement.publish');
    expect(await versionOf(target.id)).toBe(3);
    const common = {
      actor_type: 'user',
      actor_id: admin.id,
      target_type: 'user',
      target_id: target.id,
    };
    expect(await roleAuditOf(target.id)).toEqual([
      { ...common, detail: { roles: { before: [], after: ['announcer'] } } },
      { ...common, detail: { roles: { before: ['announcer'], after: [] } } },
    ]);
  });

  it('順序と重複をそろえ、同じ内容なら何も変えない', async () => {
    const admin = await signedIn(['tenant_admin']);
    const target = await addUser(a, { hasher });
    const first = await replace(admin, target.id, {
      roles: ['tenant_admin', 'announcer'],
      version: 1,
    });
    expect(await first.json()).toEqual({ roles: ['announcer', 'tenant_admin'], version: 2 });

    const same = await replace(admin, target.id, {
      roles: ['tenant_admin', 'announcer'],
      version: 2,
    });

    expect(same.status).toBe(200);
    expect(await same.json()).toEqual({ roles: ['announcer', 'tenant_admin'], version: 2 });
    expect(await versionOf(target.id)).toBe(2);
    expect(await roleAuditOf(target.id)).toHaveLength(1);

    const duplicated = await replace(admin, target.id, {
      roles: ['announcer', 'announcer'],
      version: 2,
    });

    expect(await duplicated.json()).toEqual({ roles: ['announcer'], version: 3 });
    expect(await rolesOf(target.id)).toEqual(['announcer']);
  });

  /** request の前後で、両方のテナントの users と user_roles が変わらないことを確かめる */
  async function rejected(status: number, request: () => Promise<Response>) {
    const state = () =>
      Promise.all(
        [a, b].map(async ({ ops }) => {
          const result = await ops.query<{ text: string }>(
            `SELECT concat((SELECT json_agg(u ORDER BY u.id) FROM users u),
               (SELECT json_agg(r ORDER BY r.user_id, r.role) FROM user_roles r),
               (SELECT count(*) FROM audit_logs WHERE action = 'user.role_changed')) AS text`,
          );
          return result.rows[0]?.text;
        }),
      );
    const before = await state();
    expect((await request()).status).toBe(status);
    expect(await state()).toEqual(before);
  }

  it('古い version は 409', async () => {
    const admin = await signedIn(['tenant_admin']);
    const target = await addUser(a, { hasher });
    await replace(admin, target.id, { roles: ['announcer'], version: 1 });

    await rejected(409, () => replace(admin, target.id, { roles: [], version: 1 }));
  });

  it('自分のロールは、ID が大文字でも変えられない', async () => {
    const admin = await signedIn(['tenant_admin']);

    for (const id of [admin.id.toLowerCase(), admin.id.toUpperCase()]) {
      await rejected(403, () => replace(admin, id, { roles: [], version: 1 }));
    }
  });

  it('別のテナントのユーザーは 404', async () => {
    const admin = await signedIn(['tenant_admin']);
    const other = await addUser(b, { hasher });
    const before = await Promise.all([snapshot(a.ops), snapshot(b.ops)]);

    const res = await replace(admin, other.id, { roles: ['announcer'], version: 1 });

    expect(res.status).toBe(404);
    expect(await Promise.all([snapshot(a.ops), snapshot(b.ops)])).toEqual(before);
  });

  it.each([
    ['member', { roles: ['member'], version: 1 }],
    ['system_admin', { roles: ['system_admin'], version: 1 }],
    ['未知の項目', { roles: [], version: 1, tenantId: randomUUID() }],
    ['version がない', { roles: [] }],
  ])('%s は 400', async (_, body) => {
    const admin = await signedIn(['tenant_admin']);
    const target = await addUser(a, { hasher });

    await rejected(400, () => replace(admin, target.id, body));
  });

  it.each([[[] as AssignableRole[]], [['announcer'] as AssignableRole[]]])(
    'ロール %j の人は 403',
    async (assigned) => {
      const actor = await signedIn(assigned);
      const target = await addUser(a, { hasher });

      await rejected(403, () => replace(actor, target.id, { roles: ['announcer'], version: 1 }));
    },
  );
});

describe('同時の変更', () => {
  /** 別の接続で、ロールの変更の lock を先に取る */
  async function holdLock() {
    const password = (await cluster.env.secrets.get(opsPasswordName)) ?? '';
    const holder = await cluster.connect({
      user: cluster.env.names.opsUser,
      password,
      database: a.database,
    });
    await holder.query('BEGIN');
    await holder.query(`SELECT pg_advisory_xact_lock(hashtext('groupware-lab:user-change'))`);
    return holder;
  }

  async function waitForWaiters(holder: pg.Client, count: number) {
    await expect
      .poll(
        async () => {
          const result = await holder.query<{ count: number }>(
            `SELECT count(*)::int AS count FROM pg_locks
             WHERE locktype = 'advisory' AND NOT granted
               AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
          );
          return result.rows[0]?.count;
        },
        { timeout: 10_000 },
      )
      .toBe(count);
  }

  const activeAdmins = async () =>
    (
      await a.ops.query<{ id: string }>(
        `SELECT u.id FROM users u JOIN user_roles r ON r.user_id = u.id
         WHERE r.role = 'tenant_admin' AND u.disabled_at IS NULL`,
      )
    ).rows.map((row) => row.id);

  it('2 人の管理者が互いのロールを同時に外しても、1 人は残る', async () => {
    await a.ops.query('DELETE FROM user_roles');
    const first = await signedIn(['tenant_admin']);
    const second = await signedIn(['tenant_admin']);
    const holder = await holdLock();

    const requests = Promise.all([
      replace(first, second.id, { roles: [], version: 1 }),
      replace(second, first.id, { roles: [], version: 1 }),
    ]);
    await waitForWaiters(holder, 2);
    await holder.query('COMMIT');
    const [one, two] = await requests;

    expect([one.status, two.status].sort()).toEqual([200, 403]);
    expect(await activeAdmins()).toEqual([one.status === 200 ? first.id : second.id]);
  });

  it.each([
    ['権限を失った', 403, 'DELETE FROM user_roles WHERE user_id = $1'],
    ['無効になった', 401, 'UPDATE users SET disabled_at = now() WHERE id = $1'],
  ])('lock を待つ間に、操作する人が%s場合は %i', async (_, status, change) => {
    const admin = await signedIn(['tenant_admin']);
    const target = await addUser(a, { hasher });
    const holder = await holdLock();

    const request = replace(admin, target.id, { roles: ['announcer'], version: 1 });
    await waitForWaiters(holder, 1);
    await holder.query(change, [admin.id]);
    await holder.query('COMMIT');

    expect((await request).status).toBe(status);
    expect(await rolesOf(target.id)).toEqual([]);
    expect(await versionOf(target.id)).toBe(1);
    expect(await roleAuditOf(target.id)).toEqual([]);
  });
});

describe('user_roles の制約', () => {
  it('テナントの user でも、知らないロールは入れられない', async () => {
    const user = await addUser(a, { hasher });
    const client = await cluster.connect({
      user: tenantAppUser(a.id),
      password: (await cluster.env.secrets.get(tenantPasswordName(a.id))) ?? '',
      database: a.database,
    });
    const insert = (role: string) =>
      client.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [user.id, role]);

    for (const role of ['member', 'system_admin']) {
      expect(await codeOf(insert(role))).toBe('23514');
    }
    expect(await rolesOf(user.id)).toEqual([]);
  });
});
