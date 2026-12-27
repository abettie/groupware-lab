// S3 の実体の掃除。何度実行しても、同時に動いても同じ結果になるように作る
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { assertContext } from '../db/index.ts';
import { defineJob, handleExternalJob, type ExternalJobContext } from '../jobs/index.ts';
import { objectsOf, type TenantObjects } from '../object-store/index.ts';
import { storageLimits } from './limits.ts';
import { files, notPurged, removable } from './schema.ts';

export const storagePurgeJob = defineJob({
  name: 'storage.purge',
  data: {},
  schedule: '*/10 * * * *',
});

/** 実体を消してよい行 */
function due(now: Date) {
  const before = (ms: number) => new Date(now.getTime() - ms);
  return and(
    // files_purge_ix の条件
    notPurged(files.status),
    removable(files.deletedAt, files.attachedAt),
    or(
      and(
        isNotNull(files.attachedAt),
        lte(files.deletedAt, before(storageLimits.deletedRetentionMs)),
      ),
      and(
        isNull(files.attachedAt),
        or(isNotNull(files.deletedAt), lte(files.createdAt, before(storageLimits.unattachedTtlMs))),
      ),
      // 前の回が途中で止まった行
      eq(files.status, 'purging'),
    ),
  );
}

/** purging にして受け取る。この後は、添付、完了、取得ができない */
async function claim(ctx: ExternalJobContext, after: string | undefined) {
  const where = and(due(ctx.now), after === undefined ? undefined : gt(files.id, after));
  // 添付の途中の行は、lock されているので飛ばす
  const ids = ctx.db
    .select({ id: files.id })
    .from(files)
    .where(where)
    .orderBy(asc(files.id))
    .limit(storageLimits.purgeBatch)
    .for('update', { skipLocked: true });
  return ctx.db
    .update(files)
    .set({ status: 'purging', updatedAt: ctx.now })
    .where(and(inArray(files.id, ids), where))
    .returning({ id: files.id, uploadId: files.uploadId, versionId: files.versionId });
}

type Claimed = Awaited<ReturnType<typeof claim>>[number];

async function remove(
  objects: TenantObjects,
  { id, uploadId, versionId }: Claimed,
  signal: AbortSignal,
) {
  // 先に中止する。同時の完了で object ができても、次の削除で消える
  if (uploadId !== null && versionId === null) await objects.abortUpload(id, uploadId, signal);
  await objects.deleteObject(id, signal);
}

/** 消せた行の ID を返す */
async function removeAll(ctx: ExternalJobContext, rows: readonly Claimed[]): Promise<string[]> {
  const objects = objectsOf(ctx);
  const removed: string[] = [];
  for (let i = 0; i < rows.length; i += storageLimits.purgeConcurrency) {
    const chunk = rows.slice(i, i + storageLimits.purgeConcurrency);
    const results = await Promise.allSettled(chunk.map((row) => remove(objects, row, ctx.signal)));
    removed.push(
      ...chunk.filter((_, j) => results[j]?.status === 'fulfilled').map((row) => row.id),
    );
  }
  return removed;
}

async function purgeFiles(ctx: ExternalJobContext): Promise<void> {
  assertContext(ctx);
  let purged = 0;
  let failed = 0;
  // 失敗した行を、同じ実行で繰り返さない
  let after: string | undefined;
  for (let batch = 0; batch < storageLimits.purgeMaxBatches && !ctx.signal.aborted; batch++) {
    const rows = await claim(ctx, after);
    const removed = await removeAll(ctx, rows);
    failed += rows.length - removed.length;
    if (removed.length > 0) {
      const done = await ctx.db
        .update(files)
        .set({ status: 'purged', purgedAt: ctx.now, uploadId: null, updatedAt: ctx.now })
        .where(and(inArray(files.id, removed), eq(files.status, 'purging')))
        .returning({ id: files.id });
      purged += done.length;
    }
    if (rows.length < storageLimits.purgeBatch) break;
    after = rows
      .map((row) => row.id)
      .sort()
      .at(-1);
  }
  ctx.log.info('file_purge', { purged, failed });
  // 再試行と監視のために失敗にする
  if (failed > 0) throw new Error('削除できないファイルがあります');
}

export const storageJobs = [handleExternalJob(storagePurgeJob, (ctx) => purgeFiles(ctx))] as const;
