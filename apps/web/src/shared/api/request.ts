import { toApiError } from './error.ts';

const jsonHeaders = { 'Content-Type': 'application/json' };

/** JSON を送る。失敗は ApiError にする */
export async function postJson(url: string, body: unknown): Promise<Response> {
  const res = await fetch(url, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await toApiError(res);
  return res;
}

export async function postLogout(url: string): Promise<void> {
  const res = await fetch(url, { method: 'POST', headers: jsonHeaders });
  // 401 は session がすでにないので、ログアウトできたとみなす
  if (!res.ok && res.status !== 401) throw await toApiError(res);
}
