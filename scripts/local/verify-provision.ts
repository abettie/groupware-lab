// テナントの作成が、API → job → worker → event → ops の task まで通ることを確かめる
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { appUrl } from './app-http.ts';
import type { Check } from './check.ts';
import { endpointOf, type SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { execEnv } from './env.ts';
import { readEnvFile } from './envfile.ts';
import { mustCapture } from './run.ts';
import { fetchSentMails } from './ses-messages.ts';

async function until<T>(what: string, read: () => Promise<T | undefined>): Promise<T> {
  const deadline = performance.now() + 120_000;
  while (performance.now() < deadline) {
    const value = await read();
    if (value !== undefined) return value;
    await sleep(2_000);
  }
  throw new Error(`時間内に終わりません: ${what}`);
}

/** 運用者と同じく、手元で ops を実行する */
function ops({ paths }: Context, args: string[]) {
  const env = execEnv(process.env, readEnvFile(paths.envFile), readEnvFile(paths.opsFile));
  return mustCapture('node', ['apps/server/src/entry/ops.ts', ...args], {
    env,
    cwd: paths.root,
    timeoutMs: 60_000,
  });
}

async function call(config: SlotConfig, path: string, cookie: string, body?: object) {
  const response = await fetch(`${appUrl(config)}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json', origin: appUrl(config), cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`${path} が ${String(response.status)} を返しました`);
  return response;
}

/** 設定用のメールのリンクでパスワードを決めて、ログインした Cookie を返す */
async function signIn(config: SlotConfig, loginId: string, email: string): Promise<string> {
  const token = await until('システム管理者へのメール', async () => {
    const mails = await fetchSentMails(endpointOf(config));
    const mail = mails.find((item) => item.Destination.ToAddresses?.includes(email));
    return /#token=([A-Za-z0-9_-]{43})/.exec(mail?.Body.text_part ?? '')?.[1];
  });
  const password = randomUUID();
  await call(config, '/api/system/auth/password/set', '', { token, newPassword: password });
  const response = await call(config, '/api/system/auth/login', '', { loginId, password });
  return response.headers.get('set-cookie')?.split(';')[0] ?? '';
}

interface Tenant {
  id: string;
  status: string;
  version: number;
}

export async function verifyProvisioning(
  context: Context,
  config: SlotConfig,
  check: Check,
): Promise<void> {
  await check('作成待ちのテナントは、event から起動した ops が利用中にする', async () => {
    const suffix = randomUUID().slice(0, 8);
    const loginId = `verify-${suffix}`;
    const email = `${loginId}@example.com`;
    await ops(context, ['system-admin-create', loginId, email]);
    try {
      const cookie = await signIn(config, loginId, email);
      const created = (await (
        await call(config, '/api/system/tenants', cookie, {
          code: loginId,
          name: loginId,
          initialAdmin: { loginId: 'admin', displayName: 'verify', email },
        })
      ).json()) as Tenant;
      const active = await until('テナントの作成', async () => {
        const list = await call(config, '/api/system/tenants', cookie);
        const { items } = (await list.json()) as { items: Tenant[] };
        return items.find((item) => item.id === created.id && item.status === 'active');
      });
      // 確認のたびに、worker が処理するテナントを増やさない
      await call(config, `/api/system/tenants/${active.id}/suspend`, cookie, {
        version: active.version,
      });
      return created.status === 'provisioning';
    } finally {
      await ops(context, ['system-admin-disable', loginId]);
    }
  });
}
