import {
  ChangeUserStatusInput,
  CreateUserInput,
  PasswordLinkOutput,
  UpdateUserInput,
  UserListOutput,
  UserListQuery,
  UserOutput,
} from '@groupware-lab/contract/user';
import { z } from 'zod';
import { findUser, listUsers } from '../../platform/auth/index.ts';
import { defineRoute, type AnyRoute } from '../../platform/http/index.ts';
import { changeUser, changeUserStatus, createUser, sendPasswordLink } from './service.ts';

const access = { permission: 'user.manage' } as const;
const params = z.strictObject({ userId: z.uuid() });

const list = defineRoute({
  method: 'get',
  path: '/api/users',
  access,
  request: { query: UserListQuery },
  response: UserListOutput,
  handler: (ctx, { query }) => listUsers(ctx, query),
});

const detail = defineRoute({
  method: 'get',
  path: '/api/users/:userId',
  access,
  request: { params },
  response: UserOutput,
  handler: (ctx, { params }) => findUser(ctx.db, params.userId),
});

const create = defineRoute({
  method: 'post',
  path: '/api/users',
  access,
  request: { json: CreateUserInput },
  response: UserOutput,
  status: 201,
  audit: ['user.created'],
  handler: (ctx, { json }) => createUser(ctx, json),
});

const update = defineRoute({
  method: 'patch',
  path: '/api/users/:userId',
  access,
  request: { params, json: UpdateUserInput },
  response: UserOutput,
  audit: { when: '値が変わった場合', actions: ['user.updated', 'user.email_changed'] },
  handler: (ctx, { params, json }) => changeUser(ctx, params.userId, json),
});

const disable = defineRoute({
  method: 'post',
  path: '/api/users/:userId/disable',
  access,
  request: { params, json: ChangeUserStatusInput },
  response: UserOutput,
  audit: ['user.disabled'],
  handler: (ctx, { params, json }) => changeUserStatus(ctx, 'disable', params.userId, json.version),
});

const enable = defineRoute({
  method: 'post',
  path: '/api/users/:userId/enable',
  access,
  request: { params, json: ChangeUserStatusInput },
  response: UserOutput,
  audit: ['user.enabled'],
  handler: (ctx, { params, json }) => changeUserStatus(ctx, 'enable', params.userId, json.version),
});

const passwordLink = defineRoute({
  method: 'post',
  path: '/api/users/:userId/password-link',
  access,
  request: { params },
  response: PasswordLinkOutput,
  status: 202,
  audit: ['auth.password_link_requested'],
  handler: async (ctx, { params }) => {
    await sendPasswordLink(ctx, params.userId);
    return {};
  },
});

export const userAdminRoutes = [
  list,
  detail,
  create,
  update,
  disable,
  enable,
  passwordLink,
] as const satisfies readonly AnyRoute[];
