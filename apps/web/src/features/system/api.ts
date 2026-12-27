import { SystemAuditListOutput } from '@groupware-lab/contract/system-audit';
import {
  SystemMeOutput,
  type SetSystemPasswordInput,
  type SystemLoginInput,
} from '@groupware-lab/contract/system-auth';
import {
  TenantListOutput,
  TenantOutput,
  type CreateTenantInput,
} from '@groupware-lab/contract/tenant';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { toApiError } from '../../shared/api/error.ts';
import { isSideKey, SYSTEM_KEY } from '../../shared/api/query-client.ts';
import { postJson, postLogout } from '../../shared/api/request.ts';
import { clearNotifications } from '../../shared/ui/index.ts';

/** 作成待ちがある間に、一覧を読み直す間隔 */
export const PROVISIONING_POLL_MS = 10_000;
/** 読み直すのは、作成からこの時間まで。続けると、session の操作なしの期限が切れない */
export const PROVISIONING_POLL_LIMIT_MS = 10 * 60_000;

/** 読み直して待つ作成待ちがあるか。now は、最後に一覧を取得した時刻 */
export function awaitsProvisioning(items: readonly TenantOutput[], now: number): boolean {
  return items.some(
    (tenant) =>
      tenant.status === 'provisioning' &&
      now - Date.parse(tenant.createdAt) < PROVISIONING_POLL_LIMIT_MS,
  );
}

export const systemLogin = async (input: SystemLoginInput) => {
  await postJson('/api/system/auth/login', input);
};

export const setSystemPassword = async (input: SetSystemPasswordInput) => {
  await postJson('/api/system/auth/password/set', input);
};

export const systemLogout = () => postLogout('/api/system/auth/logout');

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw await toApiError(res);
  return res.json();
}

const meKey = [SYSTEM_KEY, 'me'] as const;

export const systemMeQuery = queryOptions({
  queryKey: meKey,
  queryFn: async ({ client }) => {
    const previous = client.getQueryData<SystemMeOutput>(meKey);
    const me = SystemMeOutput.parse(await getJson('/api/system/me'));
    // 別の tab でログインし直すと管理者が替わる。前の人の cache と通知は残さない
    if (previous && previous.loginId !== me.loginId) {
      client.removeQueries({
        predicate: ({ queryKey }) => queryKey[1] !== meKey[1] && isSideKey(queryKey, 'system'),
      });
      client.getMutationCache().clear();
      clearNotifications();
    }
    return me;
  },
});

export const tenantsKey = [SYSTEM_KEY, 'tenants'] as const;

export const tenantsQuery = queryOptions({
  queryKey: tenantsKey,
  queryFn: async () => TenantListOutput.parse(await getJson('/api/system/tenants')),
  // 画面が裏にある間は、読み直さない(既定)
  refetchInterval: ({ state }) =>
    // 失敗が続く場合も打ち切れるように、失敗した時刻も見る
    awaitsProvisioning(state.data?.items ?? [], Math.max(state.dataUpdatedAt, state.errorUpdatedAt))
      ? PROVISIONING_POLL_MS
      : false,
});

export async function createTenant(input: CreateTenantInput): Promise<void> {
  await postJson('/api/system/tenants', input);
}

export async function changeTenantStatus(
  tenant: Pick<TenantOutput, 'id' | 'version'>,
  operation: 'suspend' | 'resume',
): Promise<void> {
  await postJson(`/api/system/tenants/${encodeURIComponent(tenant.id)}/${operation}`, {
    version: tenant.version,
  });
}

export const auditLogsQuery = infiniteQueryOptions({
  queryKey: [SYSTEM_KEY, 'audit-logs'],
  queryFn: async ({ pageParam }) => {
    const query =
      pageParam === null ? '' : `?${new URLSearchParams({ cursor: pageParam }).toString()}`;
    return SystemAuditListOutput.parse(await getJson(`/api/system/audit-logs${query}`));
  },
  initialPageParam: null as string | null,
  getNextPageParam: (page) => page.nextCursor,
});
