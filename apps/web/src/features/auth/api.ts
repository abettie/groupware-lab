import { MeOutput, type LoginInput } from '@groupware-lab/contract/auth';
import type {
  ChangePasswordInput,
  RequestPasswordResetInput,
  SetPasswordInput,
} from '@groupware-lab/contract/password';
import { queryOptions } from '@tanstack/react-query';
import { toApiError } from '../../shared/api/error.ts';
import { isSideKey } from '../../shared/api/query-client.ts';
import { postJson, postLogout } from '../../shared/api/request.ts';
import { clearNotifications } from '../../shared/ui/index.ts';

export const login = async (input: LoginInput) => {
  await postJson('/api/auth/login', input);
};

export const requestPasswordReset = async (input: RequestPasswordResetInput) => {
  await postJson('/api/auth/password/forgot', input);
};

export const setPassword = async (input: SetPasswordInput) => {
  await postJson('/api/auth/password/set', input);
};

export const changePassword = async (input: ChangePasswordInput) => {
  await postJson('/api/me/password', input);
};

export const logout = () => postLogout('/api/auth/logout');

async function fetchMe(): Promise<MeOutput> {
  const res = await fetch('/api/me');
  if (!res.ok) throw await toApiError(res);
  return MeOutput.parse(await res.json());
}

const meKey = ['auth', 'me'] as const;

/** 利用者を見分ける値。user の ID はテナントの中の値なので、テナントと組にする */
export function identityOf(me: MeOutput): string {
  return `${me.tenant.code}:${me.user.id}`;
}

export const meQuery = queryOptions({
  queryKey: meKey,
  queryFn: async ({ client }) => {
    const previous = client.getQueryData<MeOutput>(meKey);
    const me = await fetchMe();
    // 別の tab でログインし直すと利用者が替わる。前の人の cache と通知は残さない
    if (previous && identityOf(previous) !== identityOf(me)) {
      client.removeQueries({
        predicate: ({ queryKey }) => queryKey[0] !== meKey[0] && isSideKey(queryKey, 'tenant'),
      });
      client.getMutationCache().clear();
      clearNotifications();
    }
    return me;
  },
});
