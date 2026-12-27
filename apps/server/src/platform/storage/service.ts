// ファイルの送信、添付、取得(docs/design/detail/file-storage.md)。外部の通信は transaction の外で行う
import {
  filePurposes,
  isBlockedFileName,
  uploadPartSize,
  type FilePurpose,
  type FileSummary,
  type PartUrlsOutput,
  type StartUploadOutput,
} from '@groupware-lab/contract/common/file';
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { assertContext, assertSameTenant, type TenantDb, type TenantTx } from '../db/index.ts';
import { AppError, InvalidInputError } from '../http/index.ts';
import { objectsOf } from '../object-store/index.ts';
import type { TenantContext, UserContext } from '../tenant/index.ts';
import { storageLimits } from './limits.ts';
import { partCountOf, partSizeOf } from './parts.ts';
import { files, notPurged } from './schema.ts';
import { uploadWaitSeconds } from './upload-wait.ts';

const summary = { id: files.id, name: files.name, size: files.sizeBytes };

/** 上限を確かめて、送信中の行を作る */
async function reserve(
  ctx: UserContext,
  tx: TenantTx,
  { purpose, fileName, size }: { purpose: FilePurpose; fileName: string; size: number },
): Promise<string> {
  // テナントの送信の開始を 1 つずつにして、同時の開始で上限を超えないようにする
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('groupware-lab:file-upload'))`);
  if (size > filePurposes[purpose].maxBytes) throw new AppError('payload_too_large');

  const { unattachedTtlMs, maxUnattachedUploads, tenantMaxBytes } = storageLimits;
  // 数の上限より多くは作れないので、この件数で大きさの合計も足りる
  const recent = await tx
    .select({ createdAt: files.createdAt, sizeBytes: files.sizeBytes })
    .from(files)
    .where(
      and(
        eq(files.createdBy, ctx.user.id),
        isNull(files.attachedAt),
        gt(files.createdAt, new Date(ctx.now.getTime() - unattachedTtlMs)),
      ),
    )
    .orderBy(asc(files.createdAt))
    .limit(maxUnattachedUploads);
  const retryAfterSeconds = uploadWaitSeconds(recent, size, ctx.now);
  if (retryAfterSeconds !== undefined) {
    throw new AppError('rate_limited', { retryAfterSeconds });
  }

  const [used] = await tx
    .select({ bytes: sql<string>`coalesce(sum(${files.sizeBytes}), 0)` })
    .from(files)
    .where(notPurged(files.status));
  if (Number(used?.bytes) + size > tenantMaxBytes) throw new AppError('payload_too_large');

  const [row] = await tx
    .insert(files)
    .values({
      purpose,
      name: fileName,
      status: 'uploading',
      sizeBytes: size,
      createdBy: ctx.user.id,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    })
    .returning({ id: files.id });
  if (!row) throw new Error('ファイルの記録を作れません');
  return row.id;
}

/**
 * 送信を始める。呼ぶ前に、その用途の書き込みの権限を機能が確かめる。
 * fileName は contract の FileName を通した値を渡す。途中で失敗した行は、掃除が片付ける
 */
export async function startUpload(
  ctx: UserContext,
  input: { purpose: FilePurpose; fileName: string; size: number },
): Promise<StartUploadOutput> {
  assertContext(ctx);
  if (isBlockedFileName(input.fileName)) {
    throw new InvalidInputError([{ path: 'fileName', code: 'invalid' }]);
  }
  const fileId = await ctx.db.transaction((tx) => reserve(ctx, tx, input));
  const uploadId = await objectsOf(ctx).createUpload(fileId);
  await ctx.db
    .update(files)
    .set({ uploadId, updatedAt: ctx.now })
    .where(and(eq(files.id, fileId), eq(files.status, 'uploading')));
  return { fileId, partSize: uploadPartSize, partCount: partCountOf(input.size) };
}

/** 本人の、取り消していないファイル。ほかは存在しないものと区別しない */
async function findOwn(ctx: UserContext, fileId: string) {
  const [row] = await ctx.db
    .select({ ...summary, status: files.status, uploadId: files.uploadId })
    .from(files)
    .where(and(eq(files.id, fileId), eq(files.createdBy, ctx.user.id), isNull(files.deletedAt)));
  if (!row) throw new AppError('not_found');
  return row;
}

export async function createPartUrls(
  ctx: UserContext,
  fileId: string,
  partNumbers: readonly number[],
): Promise<PartUrlsOutput> {
  assertContext(ctx);
  const { id, status, uploadId, size } = await findOwn(ctx, fileId);
  if (status !== 'uploading' || uploadId === null) throw new AppError('invalid_state');
  if (partNumbers.some((partNumber) => partNumber > partCountOf(size))) {
    throw new InvalidInputError([{ path: 'partNumbers', code: 'too_large' }]);
  }
  const objects = objectsOf(ctx);
  const parts = await Promise.all(
    partNumbers.map(async (partNumber) => ({
      partNumber,
      url: await objects.signPart(id, { uploadId, partNumber, size: partSizeOf(size, partNumber) }),
    })),
  );
  return { parts };
}

/** 送り終えた part から object を作り、大きさを照合する。何度呼んでも同じ結果になる */
export async function completeUpload(ctx: UserContext, fileId: string): Promise<FileSummary> {
  assertContext(ctx);
  const { id, name, size, status, uploadId } = await findOwn(ctx, fileId);
  const result = { id, name, size };
  if (status === 'available') return result;
  if (status !== 'uploading') throw new AppError('not_found');
  if (uploadId === null) throw new AppError('invalid_state');

  const objects = objectsOf(ctx);
  const parts = await objects.listParts(id, uploadId);
  // 分割送信がないのは、完成した後に DB の更新だけが失敗した場合などで、実物を確かめる
  if (parts) {
    const sorted = parts.toSorted((a, b) => a.partNumber - b.partNumber);
    const expected =
      sorted.length === partCountOf(size) &&
      sorted.every((part, i) => part.partNumber === i + 1 && part.size === partSizeOf(size, i + 1));
    if (!expected) throw new AppError('upload_incomplete');
    // 失敗の理由は区別せず、続けて実物を確かめる(同時の完了が先に終わった場合など)
    await objects.completeUpload(id, uploadId, sorted);
  }
  const object = await objects.head(id);
  if (object?.size !== size) throw new AppError('upload_incomplete');

  const updated = await ctx.db
    .update(files)
    .set({ status: 'available', versionId: object.versionId, updatedAt: ctx.now })
    .where(and(eq(files.id, id), eq(files.status, 'uploading'), isNull(files.deletedAt)))
    .returning({ id: files.id });
  if (updated.length > 0) return result;
  // 同時の完了か、取り消し
  if ((await findOwn(ctx, id)).status !== 'available') throw new AppError('not_found');
  return result;
}

/** 添付していないファイルを取り消す。実体は掃除の job が消す */
export async function cancelUpload(ctx: UserContext, fileId: string): Promise<void> {
  assertContext(ctx);
  const cancelled = await ctx.db
    .update(files)
    .set({ deletedAt: ctx.now, deletedBy: ctx.user.id, updatedAt: ctx.now })
    .where(
      and(
        eq(files.id, fileId),
        eq(files.createdBy, ctx.user.id),
        isNull(files.attachedAt),
        isNull(files.deletedAt),
        inArray(files.status, ['uploading', 'available']),
      ),
    )
    .returning({ id: files.id });
  if (cancelled.length === 0) throw new AppError('not_found');
}

/** DB の ID は小文字なので、そろえて比べる */
const normalizeIds = (fileIds: readonly string[]) => fileIds.map((id) => id.toLowerCase());

function inOrder(ids: readonly string[], rows: readonly FileSummary[]): FileSummary[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return ids.flatMap((id) => byId.get(id) ?? []);
}

/**
 * 本人が送ったファイルを、機能のデータに添付する。添付先の行の追加と同じ tx で呼ぶ。
 * 1 件でも添付できなければ not_found で、tx ごと取り消す
 */
export async function attachFiles(
  ctx: UserContext,
  tx: TenantTx,
  { purpose, fileIds }: { purpose: FilePurpose; fileIds: readonly string[] },
): Promise<FileSummary[]> {
  assertSameTenant(ctx, tx);
  const ids = normalizeIds(fileIds);
  if (new Set(ids).size !== ids.length) throw new Error('添付するファイルの ID が重複しています');
  if (ids.length === 0) return [];
  const rows = await tx
    .update(files)
    .set({ attachedAt: ctx.now, updatedAt: ctx.now })
    .where(
      and(
        inArray(files.id, ids),
        eq(files.createdBy, ctx.user.id),
        eq(files.purpose, purpose),
        eq(files.status, 'available'),
        isNull(files.attachedAt),
        isNull(files.deletedAt),
      ),
    )
    .returning(summary);
  if (rows.length !== ids.length) throw new AppError('not_found');
  return inOrder(ids, rows);
}

/**
 * 添付先の削除と同じ tx で呼ぶ。実体は 30 日後に掃除の job が消す。
 * fileIds は機能の対応表から引いた値だけを渡す(画面から受け取った値を、確かめずに渡さない)
 */
export async function deleteFiles(
  ctx: TenantContext & { readonly user?: UserContext['user'] },
  tx: TenantTx,
  { purpose, fileIds }: { purpose: FilePurpose; fileIds: readonly string[] },
): Promise<void> {
  assertSameTenant(ctx, tx);
  if (fileIds.length === 0) return;
  await tx
    .update(files)
    .set({ deletedAt: ctx.now, deletedBy: ctx.user?.id ?? null, updatedAt: ctx.now })
    .where(
      and(
        inArray(files.id, normalizeIds(fileIds)),
        eq(files.purpose, purpose),
        isNotNull(files.attachedAt),
        isNull(files.deletedAt),
      ),
    );
}

/** 添付済みで、取得できる状態 */
const attached = (purpose: FilePurpose) =>
  and(
    eq(files.purpose, purpose),
    eq(files.status, 'available'),
    isNotNull(files.attachedAt),
    isNull(files.deletedAt),
  );

/** 添付の一覧。呼ぶ前に、添付先を見られることを機能が確かめる */
export async function findFiles(
  ctx: TenantContext,
  db: TenantDb | TenantTx,
  { purpose, fileIds }: { purpose: FilePurpose; fileIds: readonly string[] },
): Promise<FileSummary[]> {
  if ('transaction' in db) {
    assertContext(ctx);
    if (db !== ctx.db) throw new Error('context の db ではありません');
  } else {
    assertSameTenant(ctx, db);
  }
  if (fileIds.length === 0) return [];
  const ids = normalizeIds(fileIds);
  const rows = await db
    .select(summary)
    .from(files)
    .where(and(inArray(files.id, ids), attached(purpose)));
  return inOrder(ids, rows);
}

/**
 * 取得用の URL(期限は 5 分)。
 * 呼ぶ前に、添付先を見られることと、その添付先のファイルであることを機能が確かめる
 */
export async function createDownloadUrl(
  ctx: UserContext,
  { purpose, fileId }: { purpose: FilePurpose; fileId: string },
): Promise<{ url: string }> {
  assertContext(ctx);
  const [file] = await ctx.db
    .select({ id: files.id, name: files.name, versionId: files.versionId })
    .from(files)
    .where(and(eq(files.id, fileId), attached(purpose)));
  if (!file || file.versionId === null) throw new AppError('not_found');
  const { id, name: fileName, versionId } = file;
  return { url: await objectsOf(ctx).signDownload(id, { versionId, fileName }) };
}
