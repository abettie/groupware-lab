// システム管理者と、その認証の table(docs/design/detail/tenant-admin.md 3.1)
import { passwordPurposes } from '@groupware-lab/contract/audit/auth';
import { sql } from 'drizzle-orm';
import { check, foreignKey, index, text, unique, uuid } from 'drizzle-orm/pg-core';
import { controlTable } from '../../db/control.ts';
import { bytea, createdAt, idColumn, instant, updatedAt } from '../../db/index.ts';

/** アプリの DB user は参照だけ。追加、メールアドレスの変更、無効化は ops が行う */
export const systemAdmins = controlTable.readOnly(
  'system_admins',
  {
    id: idColumn(),
    loginId: text('login_id').notNull(),
    email: text('email').notNull(),
    disabledAt: instant('disabled_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique('system_admins_login_id_uq').on(table.loginId),
    check('system_admins_login_id_ck', sql`${table.loginId} ~ '^[a-z0-9._-]{3,64}$'`),
    check('system_admins_email_ck', sql`char_length(${table.email}) BETWEEN 3 AND 254`),
  ],
);

export const systemAdminCredentials = controlTable.entity(
  'system_admin_credentials',
  {
    systemAdminId: uuid('system_admin_id').primaryKey(),
    passwordHash: text('password_hash').notNull(),
    /** パスワードの設定と無効化で変える。session の値と違えば無効 */
    sessionStamp: uuid('session_stamp').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    foreignKey({
      name: 'system_admin_credentials_system_admin_fk',
      columns: [table.systemAdminId],
      foreignColumns: [systemAdmins.id],
    }),
    check(
      'system_admin_credentials_password_hash_ck',
      sql`starts_with(${table.passwordHash}, '$argon2id$')`,
    ),
  ],
);

/** 使えるリンクは 1 人に 1 つ。使ったら行を消す */
export const systemAdminTokens = controlTable.ephemeral(
  'system_admin_tokens',
  {
    systemAdminId: uuid('system_admin_id').primaryKey(),
    purpose: text('purpose', { enum: passwordPurposes }).notNull(),
    /** メールに書いた token の SHA-256。生の token は保存しない */
    tokenHash: bytea('token_hash').notNull(),
    expiresAt: instant('expires_at').notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    foreignKey({
      name: 'system_admin_tokens_system_admin_fk',
      columns: [table.systemAdminId],
      foreignColumns: [systemAdmins.id],
    }),
    unique('system_admin_tokens_token_hash_uq').on(table.tokenHash),
    check('system_admin_tokens_token_hash_ck', sql`octet_length(${table.tokenHash}) = 32`),
    check('system_admin_tokens_purpose_ck', sql`${table.purpose} IN ('initial', 'reset')`),
  ],
);

export const systemSessions = controlTable.ephemeral(
  'system_sessions',
  {
    /** cookie の token の SHA-256 */
    tokenHash: bytea('token_hash').primaryKey(),
    systemAdminId: uuid('system_admin_id').notNull(),
    sessionStamp: uuid('session_stamp').notNull(),
    createdAt: createdAt(),
    lastSeenAt: instant('last_seen_at').notNull(),
    expiresAt: instant('expires_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'system_sessions_system_admin_fk',
      columns: [table.systemAdminId],
      foreignColumns: [systemAdmins.id],
    }),
    check('system_sessions_token_hash_ck', sql`octet_length(${table.tokenHash}) = 32`),
    index('system_sessions_expires_at_ix').on(table.expiresAt),
    index('system_sessions_system_admin_id_ix').on(table.systemAdminId),
  ],
);
