import { setTimeout as sleep } from 'node:timers/promises';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type pg from 'pg';
import type { Migration, Migrations } from '../db/internal.ts';

async function appliedMigrations(client: pg.Client): Promise<Migration[]> {
  const table = await client.query<{ exists: boolean }>(
    `SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists`,
  );
  if (!table.rows[0]?.exists) return [];
  const result = await client.query<{ hash: string; created_at: string }>(
    'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id',
  );
  return result.rows.map((row) => ({ hash: row.hash, createdAt: Number(row.created_at) }));
}

/** 適用済みの履歴が、code の一覧の先頭と一致することを確かめる */
function assertPrefix(applied: Migration[], { entries }: Migrations): void {
  const matches = applied.every(
    (migration, i) =>
      migration.hash === entries[i]?.hash && migration.createdAt === entries[i].createdAt,
  );
  if (!matches) {
    throw new Error(
      '適用済みの migration が code と一致しません(file の書き換え、順序の入れ替わり、古い version の ops)',
    );
  }
}

const LOCK_NOT_AVAILABLE = '55P03';
const RETRIES = 5;
const RETRY_INTERVAL_MS = 1_000;

function isLockTimeout(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ((current as Error & { code?: unknown }).code === LOCK_NOT_AVAILABLE) return true;
  }
  return false;
}

/** lock を待ちきれなければ、transaction ごと間隔を空けてやり直す */
async function migrateWithRetry(client: pg.Client, migrations: Migrations): Promise<void> {
  for (let retry = 0; ; retry++) {
    try {
      await migrate(drizzle({ client }), { migrationsFolder: migrations.directory });
      return;
    } catch (error) {
      if (retry === RETRIES || !isLockTimeout(error)) throw error;
      await sleep(RETRY_INTERVAL_MS);
    }
  }
}

/** 未適用の migration は 1 つの transaction で適用される */
export async function migrateDatabase(client: pg.Client, migrations: Migrations): Promise<void> {
  assertPrefix(await appliedMigrations(client), migrations);
  await migrateWithRetry(client, migrations);
  const applied = await appliedMigrations(client);
  assertPrefix(applied, migrations);
  // drizzle は、最後に適用したものより古い日時の file を黙って飛ばす
  if (applied.length !== migrations.entries.length) {
    throw new Error('適用されていない migration があります');
  }
}
