import { sql } from 'drizzle-orm';
import { customType, integer, timestamp, uuid } from 'drizzle-orm/pg-core';

/** 日時。精度は JavaScript の Date と同じミリ秒にする */
export const instant = (name: string) =>
  timestamp(name, { withTimezone: true, precision: 3, mode: 'date' });

export const idColumn = () =>
  uuid('id')
    .primaryKey()
    .default(sql`uuidv7()`);

/** 作成時刻が分からない ID。tenant ID と無記名の回答で使う */
export const randomIdColumn = () => uuid('id').primaryKey().defaultRandom();

export const createdAt = () => instant('created_at').notNull().defaultNow();

/** 更新するときは、ctx.now を明示する */
export const updatedAt = () => instant('updated_at').notNull().defaultNow();

export const version = () => integer('version').notNull().default(1);

export const deletedAt = () => instant('deleted_at');

/** byte 列。hash を入れる */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});
