// パスワードの設定と再設定のリンク。機能の schema.ts から参照できないように、schema/ の中に置く
import { sql } from 'drizzle-orm';
import { check, foreignKey, primaryKey, text, unique, uuid } from 'drizzle-orm/pg-core';
import { passwordPurposes } from '@groupware-lab/contract/audit/auth';
import { bytea, createdAt, instant, tenantTable } from '../../db/index.ts';
import { users } from '../schema.ts';

/** 使ったら行を消す。同じ用途の行は 1 人 1 件なので、掃除はしない */
export const userTokens = tenantTable.ephemeral(
  'user_tokens',
  {
    userId: uuid('user_id').notNull(),
    purpose: text('purpose', { enum: passwordPurposes }).notNull(),
    /** メールに書いた token の SHA-256。生の token は保存しない */
    tokenHash: bytea('token_hash').notNull(),
    expiresAt: instant('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ name: 'user_tokens_user_purpose_pk', columns: [table.userId, table.purpose] }),
    foreignKey({
      name: 'user_tokens_user_fk',
      columns: [table.userId],
      foreignColumns: [users.id],
    }),
    unique('user_tokens_token_hash_uq').on(table.tokenHash),
    check('user_tokens_token_hash_ck', sql`octet_length(${table.tokenHash}) = 32`),
    check('user_tokens_purpose_ck', sql`${table.purpose} IN ('initial', 'reset')`),
  ],
);
