import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, uuid } from 'drizzle-orm/pg-core';
import { controlTable } from '../db/control.ts';
import { bytea, createdAt, instant } from '../db/index.ts';
import { tenants } from '../tenant/control-schema.ts';

export const sessions = controlTable.ephemeral(
  'sessions',
  {
    /** cookie の token の SHA-256。生の token は保存しない */
    tokenHash: bytea('token_hash').primaryKey(),
    tenantId: uuid('tenant_id').notNull(),
    userId: uuid('user_id').notNull(),
    sessionStamp: uuid('session_stamp').notNull(),
    createdAt: createdAt(),
    lastSeenAt: instant('last_seen_at').notNull(),
    expiresAt: instant('expires_at').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'sessions_tenant_fk',
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
    }),
    check('sessions_token_hash_ck', sql`octet_length(${table.tokenHash}) = 32`),
    index('sessions_expires_at_ix').on(table.expiresAt),
    index('sessions_tenant_user_ix').on(table.tenantId, table.userId),
  ],
);

/** ログインの回数の制限。key は、ログイン ID の組か接続元の hash */
export const authThrottles = controlTable.ephemeral(
  'auth_throttles',
  {
    keyHash: bytea('key_hash').primaryKey(),
    attemptCount: integer('attempt_count').notNull(),
    windowStartedAt: instant('window_started_at').notNull(),
    blockedUntil: instant('blocked_until'),
    createdAt: createdAt(),
  },
  (table) => [
    check('auth_throttles_key_hash_ck', sql`octet_length(${table.keyHash}) = 32`),
    check('auth_throttles_attempt_count_ck', sql`${table.attemptCount} >= 0`),
    index('auth_throttles_window_started_at_ix').on(table.windowStartedAt),
  ],
);
