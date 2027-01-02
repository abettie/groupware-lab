import { tenantControlJobs } from '../control/tenants/jobs.ts';
import { userAdminJobs } from '../features/user-admin/jobs.ts';
import { authControlJobs, authTenantJobs } from '../platform/auth/index.ts';
import type { ControlJobHandler, TenantJobHandler } from '../platform/jobs/index.ts';
import { storageJobs } from '../platform/storage/index.ts';

/** テナントの DB の job。機能は、自分の jobs.ts の一覧をここに足す */
export const tenantJobs = [
  // 機能ごとに 1 行(`...{機能}Jobs,`)を、機能の名前の順に足す
  ...authTenantJobs,
  ...storageJobs,
  ...userAdminJobs,
] as const satisfies readonly TenantJobHandler[];

/** 共通 DB の job */
export const controlJobs = [
  // 機能ごとに 1 行(`...{機能}Jobs,`)を、機能の名前の順に足す
  ...authControlJobs,
  ...tenantControlJobs,
] as const satisfies readonly ControlJobHandler[];
