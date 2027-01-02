import type { Permission } from '@groupware-lab/contract/common/permission';
import { describe, expect, it } from 'vitest';
import { apiRoutes } from './routes.ts';

/** 権限名を使う API と、その権限。選び間違い(全員が持つ権限を付けるなど)を見つける */
const withPermission: Record<string, Permission> = {
  'PUT /api/users/:userId/roles': 'user.manage',
  'GET /api/users': 'user.manage',
  'GET /api/users/:userId': 'user.manage',
  'POST /api/users': 'user.manage',
  'PATCH /api/users/:userId': 'user.manage',
  'POST /api/users/:userId/disable': 'user.manage',
  'POST /api/users/:userId/enable': 'user.manage',
  'POST /api/users/:userId/password-link': 'user.manage',
};

/** 権限名を使わない API。足すときは、権限が要らない理由を書く */
const withoutPermission: Record<string, { access: string; reason: string }> = {
  'POST /api/auth/login': { access: 'public', reason: 'ログインする前に呼ぶ' },
  'POST /api/auth/logout': { access: 'signed_in', reason: '自分の session を消すだけ' },
  'GET /api/me': { access: 'signed_in', reason: '自分の情報と権限を返すだけ' },
  'POST /api/auth/password/forgot': { access: 'public', reason: 'ログインできない人が呼ぶ' },
  'POST /api/auth/password/set': { access: 'public', reason: 'メールの token で本人を確かめる' },
  'POST /api/me/password': { access: 'signed_in', reason: '自分のパスワードを変えるだけ' },
  'POST /api/uploads/:fileId/parts': { access: 'signed_in', reason: '送信を始めた本人だけ' },
  'POST /api/uploads/:fileId/complete': { access: 'signed_in', reason: '送信を始めた本人だけ' },
  'DELETE /api/uploads/:fileId': {
    access: 'signed_in',
    reason: '自分の添付前の送信を取り消すだけ',
  },
  'POST /api/system/auth/login': { access: 'public', reason: 'ログインする前に呼ぶ' },
  'POST /api/system/auth/logout': { access: 'system_admin', reason: '自分の session を消すだけ' },
  'GET /api/system/me': { access: 'system_admin', reason: '自分の情報を返すだけ' },
  'POST /api/system/auth/password/set': {
    access: 'public',
    reason: 'メールの token で本人を確かめる',
  },
  'GET /api/system/audit-logs': {
    access: 'system_admin',
    reason: 'システム管理者は権限名を持たない',
  },
  'GET /api/system/tenants': { access: 'system_admin', reason: 'システム管理者は権限名を持たない' },
  'POST /api/system/tenants': {
    access: 'system_admin',
    reason: 'システム管理者は権限名を持たない',
  },
  'POST /api/system/tenants/:tenantId/suspend': {
    access: 'system_admin',
    reason: 'システム管理者は権限名を持たない',
  },
  'POST /api/system/tenants/:tenantId/resume': {
    access: 'system_admin',
    reason: 'システム管理者は権限名を持たない',
  },
};

describe('apiRoutes', () => {
  it('すべての API の access が、手書きの一覧のとおり', () => {
    const actual = Object.fromEntries(
      apiRoutes.map(({ method, path, access }) => [
        `${method.toUpperCase()} ${path}`,
        typeof access === 'string' ? access : access.permission,
      ]),
    );
    const expected = {
      ...withPermission,
      ...Object.fromEntries(
        Object.entries(withoutPermission).map(([name, { access }]) => [name, access]),
      ),
    };

    expect(actual).toEqual(expected);
  });

  it.each(['/api/me/password', '/api/system/auth/login', '/api/system/auth/password/set'])(
    'パスワードを受け取る %s は、body を小さくする',
    (target) => {
      const route = apiRoutes.find(({ path }) => path === target);

      expect(route).toHaveProperty('smallBody', true);
    },
  );
});
