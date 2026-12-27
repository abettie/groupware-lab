import { MeOutput, type LoginInput } from '@groupware-lab/contract/auth';
import type {
  ChangePasswordInput,
  RequestPasswordResetInput,
  SetPasswordInput,
} from '@groupware-lab/contract/password';
import { queryOptions } from '@tanstack/react-query';
import { toApiError } from '../../shared/api/error.ts';
import { clearNotifications } from '../../shared/ui/index.ts';

const jsonHeaders = { 'Content-Type': 'application/json' };

async function post(url: string, body: unknown): Promise<void> {
  const res = await fetch(url, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await toApiError(res);
}

export const login = (input: LoginInput) => post('/api/auth/login', input);

export const requestPasswordReset = (input: RequestPasswordResetInput) =>
  post('/api/auth/password/forgot', input);

export const setPassword = (input: SetPasswordInput) => post('/api/auth/password/set', input);

export const changePassword = (input: ChangePasswordInput) => post('/api/me/password', input);

export async function logout(): Promise<void> {
  const res = await fetch('/api/auth/logout', { method: 'POST', headers: jsonHeaders });
  // 401 は session がすでにないので、ログアウトできたとみなす
  if (!res.ok && res.status !== 401) throw await toApiError(res);
}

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
      client.removeQueries({ predicate: (query) => query.queryKey[0] !== meKey[0] });
      client.getMutationCache().clear();
      clearNotifications();
    }
    return me;
  },
});
