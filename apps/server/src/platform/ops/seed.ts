// local の確認用のユーザーを作る。パスワードは実行のたびに作り直し、どこにも保存しない
import { randomBytes, randomUUID } from 'node:crypto';
import type { AssignableRole } from '@groupware-lab/contract/common/permission';
import { hashPassword } from '../auth/index.ts';
import { systemClock } from '../clock/index.ts';
import { tenantDatabaseName } from '../db/internal.ts';
import { withOps } from './connect.ts';
import type { OpsEnvironment } from './environment.ts';
import { provisionTenant, registerTenant } from './tenants.ts';

const SEED_TENANTS = [
  { code: 'alpha', name: 'Alpha' },
  { code: 'beta', name: 'Beta' },
];
const SEED_USERS: { loginId: string; title: string; roles: AssignableRole[] }[] = [
  { loginId: 'admin', title: '管理者', roles: ['tenant_admin'] },
  { loginId: 'member', title: 'メンバー', roles: [] },
];

export interface SeededUser {
  tenantCode: string;
  loginId: string;
  /** 呼び出し元が 1 回だけ表示する */
  password: string;
}

async function seedUsers(
  env: OpsEnvironment,
  tenantId: string,
  { code, name }: { code: string; name: string },
): Promise<SeededUser[]> {
  return withOps(env, tenantDatabaseName(tenantId), async (client) => {
    const seeded: SeededUser[] = [];
    for (const { loginId, title, roles } of SEED_USERS) {
      const password = randomBytes(18).toString('base64url');
      const passwordHash = await hashPassword(password);
      const now = systemClock();
      // すでにいる人は変えない。無効にした人を、有効に戻さない
      await client.query(
        `INSERT INTO public.users (login_id, display_name, email)
         VALUES ($1, $2, $3) ON CONFLICT (login_id) DO NOTHING`,
        [loginId, `${name} ${title}`, `${loginId}@${code}.example`],
      );
      // session_stamp を変えて、前の session を切る
      await client.query(
        `INSERT INTO public.user_credentials (user_id, password_hash, session_stamp)
         SELECT id, $2, $3 FROM public.users WHERE login_id = $1
         ON CONFLICT (user_id) DO UPDATE SET password_hash = excluded.password_hash,
           session_stamp = excluded.session_stamp, updated_at = $4`,
        [loginId, passwordHash, randomUUID(), now],
      );
      for (const role of roles) {
        await client.query(
          `INSERT INTO public.user_roles (user_id, role)
           SELECT id, $2 FROM public.users WHERE login_id = $1
           ON CONFLICT DO NOTHING`,
          [loginId, role],
        );
      }
      seeded.push({ tenantCode: code, loginId, password });
    }
    return seeded;
  });
}

/** テナントとユーザーを作る。local だけで使える */
export async function seed(env: OpsEnvironment, target: 'local' | 'aws'): Promise<SeededUser[]> {
  if (target !== 'local') throw new Error('seed は local だけで使えます');
  const seeded: SeededUser[] = [];
  for (const tenant of SEED_TENANTS) {
    const tenantId = await registerTenant(env, tenant);
    await provisionTenant(env, tenantId);
    seeded.push(...(await seedUsers(env, tenantId, tenant)));
  }
  return seeded;
}
