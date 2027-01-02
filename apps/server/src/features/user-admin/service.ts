// テナント管理者によるユーザーの管理(docs/design/detail/user-admin.md)
import type { CreateUserInput, UpdateUserInput, UserOutput } from '@groupware-lab/contract/user';
import { recentAuditTimes, recordAudit } from '../../platform/audit/index.ts';
import {
  disableUser,
  enableUser,
  findUser,
  insertUser,
  lockUser,
  lockUserAdmin,
  lockUserChange,
  requestPasswordLink,
  updateUser,
  type LockedUser,
} from '../../platform/auth/index.ts';
import type { TenantTx } from '../../platform/db/index.ts';
import { AppError, convertViolation } from '../../platform/http/index.ts';
import { enqueue } from '../../platform/jobs/index.ts';
import type { UserContext } from '../../platform/tenant/index.ts';
import { previousEmailJob } from './job-types.ts';
import { sendLimits } from './limits.ts';

/** メールを送る操作の記録 */
const sendActions = ['user.created', 'user.email_changed', 'auth.password_link_requested'] as const;

/** 次に送れるまでの秒数。送れる場合は 0 */
async function secondsUntilAllowed(
  ctx: UserContext,
  tx: TenantTx,
  limit: number,
  targetId?: string,
): Promise<number> {
  const since = new Date(ctx.now.getTime() - sendLimits.windowMs);
  const times = await recentAuditTimes(tx, { actions: sendActions, targetId, since, limit });
  const oldest = times.at(-1);
  if (times.length < limit || !oldest) return 0;
  return Math.max(1, Math.ceil((oldest.getTime() - since.getTime()) / 1000));
}

/** lock の中で、監査ログに残す前に呼ぶ。登録では、対象の ID がまだない */
async function assertCanSend(ctx: UserContext, tx: TenantTx, userId?: string): Promise<void> {
  const wait = Math.max(
    await secondsUntilAllowed(ctx, tx, sendLimits.perTenant),
    userId === undefined ? 0 : await secondsUntilAllowed(ctx, tx, sendLimits.perUser, userId),
  );
  if (wait > 0) throw new AppError('rate_limited', { retryAfterSeconds: wait });
}

export function createUser(ctx: UserContext, input: CreateUserInput): Promise<UserOutput> {
  const { loginId, displayName, email, phoneNumber = null } = input;
  return convertViolation({ users_login_id_uq: 'login_id_taken' }, () =>
    ctx.db.transaction(async (tx) => {
      await lockUserAdmin(ctx, tx);
      await assertCanSend(ctx, tx);
      const id = await insertUser(ctx, tx, { loginId, displayName, email, phoneNumber });
      await recordAudit(ctx, tx, {
        action: 'user.created',
        targetId: id,
        detail: {
          loginId,
          displayName,
          email,
          ...(phoneNumber !== null && { phoneNumber }),
        },
      });
      await requestPasswordLink(ctx, tx, id);
      return findUser(tx, id);
    }),
  );
}

/** 今の値と違う項目だけ */
function changesOf(current: LockedUser, { displayName, email, phoneNumber }: UpdateUserInput) {
  return {
    ...(displayName !== undefined && displayName !== current.displayName && { displayName }),
    ...(email !== undefined && email !== current.email && { email }),
    ...(phoneNumber !== undefined && phoneNumber !== current.phoneNumber && { phoneNumber }),
  };
}

/** 招待中の人には新しい宛先に招待を送り直し、パスワードのある人は前の宛先に知らせる */
async function recordEmailChange(
  ctx: UserContext,
  tx: TenantTx,
  current: LockedUser,
  email: string,
): Promise<void> {
  const auditLogId = await recordAudit(ctx, tx, {
    action: 'user.email_changed',
    targetId: current.id,
    detail: { email: { before: current.email, after: email } },
  });
  if (current.hasPassword) {
    await enqueue(ctx, tx, previousEmailJob, { auditLogId });
  } else if (current.disabledAt === null) {
    await requestPasswordLink(ctx, tx, current.id);
  }
}

export function changeUser(
  ctx: UserContext,
  userId: string,
  input: UpdateUserInput,
): Promise<UserOutput> {
  return ctx.db.transaction(async (tx) => {
    await lockUserAdmin(ctx, tx);
    const current = await lockUser(tx, userId);
    const changes = changesOf(current, input);
    const { email, ...profile } = changes;
    // 入力の ID は大文字でも届くので、DB から読んだ ID で比べる
    if (current.id === ctx.user.id && email !== undefined) throw new AppError('forbidden');
    if (current.version !== input.version) throw new AppError('version_conflict');
    if (Object.keys(changes).length === 0) return findUser(tx, current.id);
    if (email !== undefined) await assertCanSend(ctx, tx, current.id);
    await updateUser(ctx, tx, current, changes);
    if (Object.keys(profile).length > 0) {
      const { displayName, phoneNumber } = profile;
      await recordAudit(ctx, tx, {
        action: 'user.updated',
        targetId: current.id,
        detail: {
          ...(displayName !== undefined && {
            displayName: { before: current.displayName, after: displayName },
          }),
          ...(phoneNumber !== undefined && {
            phoneNumber: { before: current.phoneNumber, after: phoneNumber },
          }),
        },
      });
    }
    if (email !== undefined) await recordEmailChange(ctx, tx, current, email);
    return findUser(tx, current.id);
  });
}

const statusChanges = {
  disable: { fromDisabled: false, apply: disableUser, action: 'user.disabled' },
  enable: { fromDisabled: true, apply: enableUser, action: 'user.enabled' },
} as const;

export function changeUserStatus(
  ctx: UserContext,
  operation: keyof typeof statusChanges,
  userId: string,
  version: number,
): Promise<UserOutput> {
  const { fromDisabled, apply, action } = statusChanges[operation];
  return ctx.db.transaction(async (tx) => {
    const target = await lockUserChange(ctx, tx, userId);
    if (target.version !== version) throw new AppError('version_conflict');
    if ((target.disabledAt !== null) !== fromDisabled) throw new AppError('invalid_state');
    await apply(ctx, tx, target);
    await recordAudit(ctx, tx, { action, targetId: target.id });
    return findUser(tx, target.id);
  });
}

export async function sendPasswordLink(ctx: UserContext, userId: string): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const target = await lockUserChange(ctx, tx, userId);
    if (target.disabledAt !== null) throw new AppError('invalid_state');
    await assertCanSend(ctx, tx, target.id);
    await recordAudit(ctx, tx, { action: 'auth.password_link_requested', targetId: target.id });
    await requestPasswordLink(ctx, tx, target.id);
  });
}
