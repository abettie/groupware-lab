// 期限切れの session と回数の行の掃除。ログインのときの掃除は、大量の失敗に追いつかない
import { eq } from 'drizzle-orm';
import { defineControlJob, handleControlJob, handleMailJob } from '../jobs/index.ts';
import { mail } from '../mail/index.ts';
import { passwordChangedJob, passwordLinkJob, passwordResetJob } from './job-types.ts';
import { defaultAuthLimits } from './limits.ts';
import { passwordChangedMail } from './mails.ts';
import { issuePasswordLink } from './password-links.ts';
import { users } from './schema.ts';
import { deleteExpiredSessions } from './sessions.ts';
import { systemSessions } from './system/control-schema.ts';
import { systemAuthControlJobs } from './system/jobs.ts';
import { deleteStaleThrottles } from './throttle.ts';

const limits = { ...defaultAuthLimits, cleanupBatch: 1000 };
/** 1 回の実行で消すのは、1 種類につき 10,000 件まで。残りは次の回が消す */
const MAX_BATCHES = 10;

/** 1 batch に満たなくなるまで繰り返して、消した件数を返す */
async function drain(remove: () => Promise<number>): Promise<number> {
  let total = 0;
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const removed = await remove();
    total += removed;
    if (removed < limits.cleanupBatch) break;
  }
  return total;
}

export const authCleanupJob = defineControlJob({
  name: 'auth.cleanup',
  data: {},
  schedule: '*/10 * * * *',
});

export const authControlJobs = [
  handleControlJob(authCleanupJob, async (ctx, tx) => {
    const expiredLogins = await drain(() => deleteExpiredSessions(tx, ctx.now, limits));
    const staleThrottles = await drain(() => deleteStaleThrottles(tx, ctx.now, limits));
    const expiredSystemLogins = await drain(() =>
      deleteExpiredSessions(tx, ctx.now, limits, systemSessions),
    );
    ctx.log.info('auth_cleanup', { expiredLogins, expiredSystemLogins, staleThrottles });
  }),
  ...systemAuthControlJobs,
] as const;

export const authTenantJobs = [
  // 申請の API は該当者を調べないので、ここで探す
  handleMailJob(passwordResetJob, (ctx, tx, { loginId }) =>
    issuePasswordLink(ctx, tx, eq(users.loginId, loginId)),
  ),
  handleMailJob(passwordLinkJob, (ctx, tx, { userId }) =>
    issuePasswordLink(ctx, tx, eq(users.id, userId)),
  ),
  handleMailJob(passwordChangedJob, async (_, tx, { userId, changedAt }) => {
    const [user] = await tx
      .select({ email: users.email, disabledAt: users.disabledAt })
      .from(users)
      .where(eq(users.id, userId));
    if (!user || user.disabledAt !== null) return null;
    return mail(passwordChangedMail, user.email, {
      changedAt: new Date(changedAt),
      url: '/password/forgot',
    });
  }),
] as const;
