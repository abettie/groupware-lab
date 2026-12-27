import { LoginInput, MeOutput } from '@groupware-lab/contract/auth';
import { ReplaceRolesInput, RolesOutput } from '@groupware-lab/contract/user-role';
import { z } from 'zod';
import { defineRoute, type AnyRoute } from '../http/index.ts';
import { boundTo } from './request-binding.ts';
import { replaceUserRoles } from './user-roles.ts';

const login = defineRoute({
  method: 'post',
  path: '/api/auth/login',
  access: 'public',
  request: { json: LoginInput },
  response: null,
  audit: ['auth.login_succeeded'],
  handler: async (ctx, { json }) => {
    const { service, cookies } = boundTo(ctx);
    await service.login(ctx, cookies, json);
    return undefined;
  },
});

const logout = defineRoute({
  method: 'post',
  path: '/api/auth/logout',
  access: 'signed_in',
  response: null,
  audit: ['auth.logged_out'],
  handler: async (ctx) => {
    const { service, cookies } = boundTo(ctx);
    await service.logout(ctx, cookies);
    return undefined;
  },
});

const me = defineRoute({
  method: 'get',
  path: '/api/me',
  access: 'signed_in',
  response: MeOutput,
  handler: (ctx) => boundTo(ctx).service.me(ctx),
});

const replaceRoles = defineRoute({
  method: 'put',
  path: '/api/users/:userId/roles',
  access: { permission: 'user.manage' },
  request: { params: z.strictObject({ userId: z.uuid() }), json: ReplaceRolesInput },
  response: RolesOutput,
  audit: { when: 'ロールが変わった場合', actions: ['user.role_changed'] },
  handler: (ctx, { params, json }) => replaceUserRoles(ctx, params.userId, json),
});

export const authRoutes = [login, logout, me, replaceRoles] as const satisfies readonly AnyRoute[];
