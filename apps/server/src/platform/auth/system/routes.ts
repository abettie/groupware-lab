import {
  SetSystemPasswordInput,
  SystemLoginInput,
  SystemMeOutput,
} from '@groupware-lab/contract/system-auth';
import { defineRoute, type AnyRoute } from '../../http/index.ts';
import { boundTo } from '../request-binding.ts';

const login = defineRoute({
  method: 'post',
  path: '/api/system/auth/login',
  access: 'public',
  request: { json: SystemLoginInput },
  smallBody: true,
  response: null,
  audit: ['system_auth.login_succeeded'],
  handler: async (ctx, { json }) => {
    const { system, cookies } = boundTo(ctx);
    await system.service.login(ctx, cookies, json);
    return undefined;
  },
});

const logout = defineRoute({
  method: 'post',
  path: '/api/system/auth/logout',
  access: 'system_admin',
  response: null,
  audit: ['system_auth.logged_out'],
  handler: async (ctx) => {
    const { system, cookies } = boundTo(ctx);
    await system.service.logout(ctx, cookies);
    return undefined;
  },
});

const me = defineRoute({
  method: 'get',
  path: '/api/system/me',
  access: 'system_admin',
  response: SystemMeOutput,
  handler: (ctx) => boundTo(ctx).system.service.me(ctx),
});

const setPassword = defineRoute({
  method: 'post',
  path: '/api/system/auth/password/set',
  access: 'public',
  request: { json: SetSystemPasswordInput },
  smallBody: true,
  response: null,
  audit: ['system_auth.password_set'],
  handler: async (ctx, { json }) => {
    await boundTo(ctx).system.passwords.set(ctx, json);
    return undefined;
  },
});

export const systemAuthRoutes = [
  login,
  logout,
  me,
  setPassword,
] as const satisfies readonly AnyRoute[];
