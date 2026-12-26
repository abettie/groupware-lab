// 期限切れの session と回数の行の掃除。ログインのときの掃除は、大量の失敗に追いつかない
import { defineControlJob, handleControlJob } from '../jobs/index.ts';
import { defaultAuthLimits } from './limits.ts';
import { deleteExpiredSessions } from './sessions.ts';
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

export const authJobs = [
  handleControlJob(authCleanupJob, async (ctx, tx) => {
    const expiredLogins = await drain(() => deleteExpiredSessions(tx, ctx.now, limits));
    const staleThrottles = await drain(() => deleteStaleThrottles(tx, ctx.now, limits));
    ctx.log.info('auth_cleanup', { expiredLogins, staleThrottles });
  }),
];
