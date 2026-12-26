// パスワードの hash。機能の schema.ts から参照できないように、schema/ の中に置く
import { sql } from 'drizzle-orm';
import { check, foreignKey, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, tenantTable, updatedAt } from '../../db/index.ts';
import { users } from '../schema.ts';

export const userCredentials = tenantTable.entity(
  'user_credentials',
  {
    userId: uuid('user_id').primaryKey(),
    passwordHash: text('password_hash').notNull(),
    /** パスワードの設定と変更、無効化で変える。session の値と違えば無効 */
    sessionStamp: uuid('session_stamp').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'user_credentials_user_fk',
      columns: [table.userId],
      foreignColumns: [users.id],
    }),
    check(
      'user_credentials_password_hash_ck',
      sql`starts_with(${table.passwordHash}, '$argon2id$')`,
    ),
  ],
);
