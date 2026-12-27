import { LoginInput, MeOutput } from '@groupware-lab/contract/auth';
import {
  ChangePasswordInput,
  RequestPasswordResetInput,
  RequestPasswordResetOutput,
  SetPasswordInput,
} from '@groupware-lab/contract/password';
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

const forgotPassword = defineRoute({
  method: 'post',
  path: '/api/auth/password/forgot',
  access: 'public',
  request: { json: RequestPasswordResetInput },
  response: RequestPasswordResetOutput,
  status: 202,
  audit: { when: 'テナントが利用中の場合', actions: ['auth.password_reset_requested'] },
  handler: async (ctx, { json }) => {
    await boundTo(ctx).passwords.requestReset(ctx, json);
    return {};
  },
});

const setPassword = defineRoute({
  method: 'post',
  path: '/api/auth/password/set',
  access: 'public',
  request: { json: SetPasswordInput },
  response: null,
  audit: ['auth.password_set'],
  handler: async (ctx, { json }) => {
    await boundTo(ctx).passwords.set(ctx, json);
    return undefined;
  },
});

const changePassword = defineRoute({
  method: 'post',
  path: '/api/me/password',
  access: 'signed_in',
  request: { json: ChangePasswordInput },
  smallBody: true,
  response: null,
  audit: ['auth.password_changed'],
  handler: async (ctx, { json }) => {
    const { passwords, cookies } = boundTo(ctx);
    await passwords.change(ctx, cookies, json);
    return undefined;
  },
});

export const authRoutes = [
  login,
  logout,
  me,
  replaceRoles,
  forgotPassword,
  setPassword,
  changePassword,
] as const satisfies readonly AnyRoute[];
