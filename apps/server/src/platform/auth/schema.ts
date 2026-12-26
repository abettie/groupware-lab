import { sql } from 'drizzle-orm';
import { check, text, unique } from 'drizzle-orm/pg-core';
import { createdAt, idColumn, instant, tenantTable, updatedAt, version } from '../db/index.ts';

/** テナントのユーザー。ほかの機能の table は、外部キーでここを参照する */
export const users = tenantTable.entity(
  'users',
  {
    id: idColumn(),
    loginId: text('login_id').notNull(),
    displayName: text('display_name').notNull(),
    email: text('email').notNull(),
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
  ],
);
