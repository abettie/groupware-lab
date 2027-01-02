import { sql } from 'drizzle-orm';
import { check, index, text, unique } from 'drizzle-orm/pg-core';
import { createdAt, idColumn, instant, tenantTable, updatedAt, version } from '../db/index.ts';

/** テナントのユーザー。ほかの機能の table は、外部キーでここを参照する */
export const users = tenantTable.entity(
  'users',
  {
    id: idColumn(),
    loginId: text('login_id').notNull(),
    displayName: text('display_name').notNull(),
    email: text('email').notNull(),
    /** 任意。内線を含む */
    phoneNumber: text('phone_number'),
    disabledAt: instant('disabled_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (table) => [
    unique('users_login_id_uq').on(table.loginId),
    check('users_login_id_ck', sql`${table.loginId} ~ '^[a-z0-9._-]{3,64}$'`),
    check('users_display_name_ck', sql`char_length(${table.displayName}) BETWEEN 1 AND 100`),
    check('users_email_ck', sql`char_length(${table.email}) BETWEEN 3 AND 254`),
    // contract の PhoneNumber と同じ規則にする
    check('users_phone_number_ck', sql`${table.phoneNumber} ~ '^[0-9+() -]{1,30}$'`),
    // 同じメールアドレスの人を探す
    index('users_email_lower_ix').on(sql`lower(${table.email})`),
  ],
);
