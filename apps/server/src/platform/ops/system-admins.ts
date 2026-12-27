// システム管理者の作成、再設定、無効化(docs/design/detail/tenant-admin.md 2 章)
import { randomUUID } from 'node:crypto';
import { LoginId } from '@groupware-lab/contract/auth';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { recordControlAudit } from '../audit/index.ts';
import {
  systemAdminCredentials,
  systemAdmins,
  systemAdminTokens,
  systemSessions,
} from '../auth/system/control-schema.ts';
import { requestSystemPasswordLink } from '../auth/index.ts';
import type { ControlTx } from '../db/control.ts';
import { withOpsControl } from './context.ts';
import type { OpsEnvironment } from './environment.ts';

/** error の message には、入力の値を入れない */
function parse<T>(schema: z.ZodType<T>, value: unknown, name: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`${name}の形式が正しくありません`);
  return result.data;
}

const Email = z.email().max(254);

async function findAdmin(tx: ControlTx, loginId: string) {
  const [admin] = await tx
    .select({ id: systemAdmins.id, disabledAt: systemAdmins.disabledAt })
    .from(systemAdmins)
    .where(eq(systemAdmins.loginId, loginId))
    // FOR UPDATE は、設定中の transaction の外部キーの確認と互いに待ち合う
    .for('no key update');
  if (!admin) throw new Error('システム管理者がいません');
  return admin;
}

/** 作成して、設定用のメールの job を登録する。ID を返す */
export async function createSystemAdmin(
  env: OpsEnvironment,
  input: { loginId: string; email: string },
): Promise<string> {
  const loginId = parse(LoginId, input.loginId, 'ログイン ID ');
  const email = parse(Email, input.email, 'メールアドレス');
  return withOpsControl(env, (ctx) =>
    ctx.control.transaction(async (tx) => {
      const [created] = await tx
        .insert(systemAdmins)
        .values({ loginId, email, createdAt: ctx.now, updatedAt: ctx.now })
        .onConflictDoNothing({ target: systemAdmins.loginId })
        .returning({ id: systemAdmins.id });
      if (!created) throw new Error('すでにあります。再設定は system-admin-reset');
      await recordControlAudit(ctx, tx, {
        action: 'system_admin.created',
        targetId: created.id,
        detail: { loginId, email },
        actor: 'ops',
      });
      await requestSystemPasswordLink(ctx, tx, created.id);
      return created.id;
    }),
  );
}

/** 設定用のメールを送り直す。ID を返す */
export async function resetSystemAdmin(env: OpsEnvironment, input: string): Promise<string> {
  const loginId = parse(LoginId, input, 'ログイン ID ');
  return withOpsControl(env, (ctx) =>
    ctx.control.transaction(async (tx) => {
      const admin = await findAdmin(tx, loginId);
      if (admin.disabledAt !== null) throw new Error('無効なシステム管理者です');
      await recordControlAudit(ctx, tx, {
        action: 'system_admin.password_link_requested',
        targetId: admin.id,
        actor: 'ops',
      });
      await requestSystemPasswordLink(ctx, tx, admin.id);
      return admin.id;
    }),
  );
}

/** 無効にする。無効済みなら何も変えない */
export async function disableSystemAdmin(
  env: OpsEnvironment,
  input: string,
): Promise<{ systemAdminId: string; changed: boolean }> {
  const loginId = parse(LoginId, input, 'ログイン ID ');
  return withOpsControl(env, (ctx) =>
    ctx.control.transaction(async (tx) => {
      const { id, disabledAt } = await findAdmin(tx, loginId);
      if (disabledAt !== null) return { systemAdminId: id, changed: false };
      await tx
        .update(systemAdmins)
        .set({ disabledAt: ctx.now, updatedAt: ctx.now })
        .where(eq(systemAdmins.id, id));
      // credentials より先に消す。設定の途中なら、ここで終わるのを待つ
      await tx.delete(systemAdminTokens).where(eq(systemAdminTokens.systemAdminId, id));
      await tx
        .update(systemAdminCredentials)
        .set({ sessionStamp: randomUUID(), updatedAt: ctx.now })
        .where(eq(systemAdminCredentials.systemAdminId, id));
      await tx.delete(systemSessions).where(eq(systemSessions.systemAdminId, id));
      await recordControlAudit(ctx, tx, {
        action: 'system_admin.disabled',
        targetId: id,
        actor: 'ops',
      });
      return { systemAdminId: id, changed: true };
    }),
  );
}
