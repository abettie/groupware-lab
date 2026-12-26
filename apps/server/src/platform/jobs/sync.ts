// queue と定期実行の定義を DB に反映する。ops の接続で、migration の後に呼ぶ
import { DEAD_LETTER, withBoss, type ExecuteSql } from './boss.ts';
import { holdsLoginId, type JobDefinition } from './define.ts';
import { assertQueueDefinitions } from './queue-check.ts';

const DAY = 24 * 60 * 60;
const TIME_ZONE = 'Asia/Tokyo';

const queueOptions = (job: JobDefinition) => ({
  // 約 2〜4 時間の障害に耐える
  retryLimit: 8,
  retryDelay: 30,
  retryBackoff: true,
  retryDelayMax: 3600,
  expireInSeconds: job.timeoutSeconds,
  deadLetter: DEAD_LETTER,
  // ログイン ID は、完了した後に長く残さない
  deleteAfterSeconds: (holdsLoginId(job) ? 1 : 7) * DAY,
  retentionSeconds: 14 * DAY,
});

/** 定義から消えた queue は、残っている job のために残す。定期実行は消す */
export async function syncJobs(executeSql: ExecuteSql, jobs: readonly JobDefinition[]) {
  await assertQueueDefinitions(executeSql);
  await withBoss(executeSql, async (boss) => {
    const upsert = async (name: string, options: Partial<ReturnType<typeof queueOptions>>) => {
      if (await boss.getQueue(name)) await boss.updateQueue(name, options);
      else await boss.createQueue(name, options);
    };
    // ほかの queue が参照するので、先に作る
    await upsert(DEAD_LETTER, { retentionSeconds: 30 * DAY });
    for (const job of jobs) await upsert(job.name, queueOptions(job));

    const scheduled = new Set(jobs.filter((job) => job.schedule).map((job) => job.name));
    for (const { name, key } of await boss.getSchedules()) {
      if (!scheduled.has(name) || key !== '') await boss.unschedule(name, key);
    }
    for (const { name, schedule } of jobs) {
      if (schedule === undefined) continue;
      // worker が止まっていて逃した分は、再開したときに 1 回だけ実行する
      await boss.schedule(name, schedule, { data: {} }, { tz: TIME_ZONE, missed: 'once' });
    }
  });
}
