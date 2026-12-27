// テナントの管理のテストの共通部品
import { randomBytes } from 'node:crypto';
import type { CreateTenantInput, TenantOutput } from '@groupware-lab/contract/tenant';
import { systemSignIn, addSystemAdmin, controlOps } from './system-auth.ts';
import type { AuthFixture } from './auth.ts';
import type { TestCluster } from './cluster.ts';
import type { PasswordHasher } from '../../src/platform/auth/password-hasher.ts';

export function tenantInput(): CreateTenantInput {
  const code = `t-${randomBytes(6).toString('hex')}`;
  return {
    code,
    name: `Test ${code}`,
    initialAdmin: {
      displayName: `管理者 ${code}`,
      loginId: `admin-${code}`,
      email: `admin@${code}.example`,
    },
  };
}

/** システム管理者を作ってログインする */
export async function systemActor(
  cluster: TestCluster,
  fixture: AuthFixture,
  hasher: PasswordHasher,
) {
  const admin = await addSystemAdmin(cluster, hasher);
  const cookie = await systemSignIn(fixture, admin);
  return { ...admin, cookie };
}

export async function createViaApi(
  fixture: AuthFixture,
  cookie: string,
  input: CreateTenantInput = tenantInput(),
): Promise<TenantOutput> {
  const response = await fixture.send('POST', '/api/system/tenants', { cookie, body: input });
  if (response.status !== 201) throw new Error(`作成できません: ${String(response.status)}`);
  return (await response.json()) as TenantOutput;
}

export const changeStatus = (
  fixture: AuthFixture,
  cookie: string,
  operation: 'suspend' | 'resume',
  tenantId: string,
  version: number,
) =>
  fixture.send('POST', `/api/system/tenants/${tenantId}/${operation}`, {
    cookie,
    body: { version },
  });

export async function controlRows<T extends object>(
  cluster: TestCluster,
  statement: string,
  values: unknown[] = [],
): Promise<T[]> {
  return (await (await controlOps(cluster)).query<T>(statement, values)).rows;
}
