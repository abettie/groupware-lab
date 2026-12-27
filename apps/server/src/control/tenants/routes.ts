import {
  ChangeTenantStatusInput,
  CreateTenantInput,
  TenantListOutput,
  TenantOutput,
} from '@groupware-lab/contract/tenant';
import { z } from 'zod';
import { defineRoute, type AnyRoute } from '../../platform/http/index.ts';
import { changeTenantStatus, createTenant, listTenants } from './service.ts';

// system の API だけは、操作の対象として path にテナントの ID を置く
const params = z.strictObject({ tenantId: z.uuid() });

const list = defineRoute({
  method: 'get',
  path: '/api/system/tenants',
  access: 'system_admin',
  response: TenantListOutput,
  handler: (ctx) => listTenants(ctx),
});

const create = defineRoute({
  method: 'post',
  path: '/api/system/tenants',
  access: 'system_admin',
  request: { json: CreateTenantInput },
  response: TenantOutput,
  status: 201,
  audit: ['tenant.created'],
  handler: (ctx, { json }) => createTenant(ctx, json),
});

const suspend = defineRoute({
  method: 'post',
  path: '/api/system/tenants/:tenantId/suspend',
  access: 'system_admin',
  request: { params, json: ChangeTenantStatusInput },
  response: TenantOutput,
  audit: ['tenant.suspended'],
  handler: (ctx, { params, json }) =>
    changeTenantStatus(ctx, 'suspend', params.tenantId, json.version),
});

const resume = defineRoute({
  method: 'post',
  path: '/api/system/tenants/:tenantId/resume',
  access: 'system_admin',
  request: { params, json: ChangeTenantStatusInput },
  response: TenantOutput,
  audit: ['tenant.resumed'],
  handler: (ctx, { params, json }) =>
    changeTenantStatus(ctx, 'resume', params.tenantId, json.version),
});

export const tenantRoutes = [list, create, suspend, resume] as const satisfies readonly AnyRoute[];
