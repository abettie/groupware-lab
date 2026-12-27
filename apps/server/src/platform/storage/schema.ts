import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  text,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from '../auth/schema.ts';
import { createdAt, deletedAt, idColumn, instant, tenantTable, updatedAt } from '../db/index.ts';

export const fileStatuses = ['uploading', 'available', 'purging', 'purged'] as const;

/** ファイルの記録。行は消さない。S3 の key は保存せず、ID から作る */
/**
 * 部分 index の条件。問い合わせにも同じ式を入れると、planner が index を使える。
 * 値を parameter にすると条件の一致が分からなくなることがあるので、文字列で書く
 */
export const notPurged = (status: AnyPgColumn) => sql`${status} <> 'purged'`;
/** 掃除の対象になりうる行。使用中の行(添付済みで未削除)を含まない */
export const removable = (deletedAt: AnyPgColumn, attachedAt: AnyPgColumn) =>
  sql`(${deletedAt} IS NOT NULL OR ${attachedAt} IS NULL)`;

export const files = tenantTable.entity(
  'files',
  {
    id: idColumn(),
    // 用途は増えるので、CHECK は付けない
    purpose: text('purpose').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: fileStatuses }).notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    uploadId: text('upload_id'),
    versionId: text('version_id'),
    createdBy: uuid('created_by').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    attachedAt: instant('attached_at'),
    deletedAt: deletedAt(),
    deletedBy: uuid('deleted_by'),
    purgedAt: instant('purged_at'),
  },
  (table) => [
    foreignKey({
      name: 'files_created_by_fk',
      columns: [table.createdBy],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: 'files_deleted_by_fk',
      columns: [table.deletedBy],
      foreignColumns: [users.id],
    }),
    check(
      'files_status_ck',
      sql`${table.status} IN ('uploading', 'available', 'purging', 'purged')`,
    ),
    check('files_size_ck', sql`${table.sizeBytes} >= 0`),
    check('files_name_ck', sql`char_length(${table.name}) BETWEEN 1 AND 200`),
    check(
      'files_version_ck',
      sql`${table.status} <> 'available' OR ${table.versionId} IS NOT NULL`,
    ),
    check('files_attached_ck', sql`${table.attachedAt} IS NULL OR ${table.status} <> 'uploading'`),
    // 掃除が ID の順にたどる。使用中の行を含まないので、全行は読まない
    index('files_purge_ix')
      .on(table.id)
      .where(sql`${notPurged(table.status)} AND ${removable(table.deletedAt, table.attachedAt)}`),
    // 容量の合計は、この index だけで計算できる
    index('files_size_ix').on(table.sizeBytes).where(notPurged(table.status)),
    index('files_unattached_ix')
      .on(table.createdBy, table.createdAt)
      .where(sql`${table.attachedAt} IS NULL`),
  ],
);
