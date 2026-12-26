import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { z } from 'zod';
import type { Placement } from './tables.ts';

export interface Migration {
  hash: string;
  createdAt: number;
}

export interface Migrations {
  directory: string;
  entries: Migration[];
  /** 最後の migration の日時。テナント DB の schema_version と比べる */
  latest: number;
}

const Journal = z.object({ entries: z.array(z.object({ tag: z.string() })) });

/** apps/server にある、共通 DB かテナント DB の migration を読む */
export function loadAppMigrations(appDirectory: string, placement: Placement): Migrations {
  return loadMigrations(join(appDirectory, 'migrations', placement));
}

/** drizzle は古い日時の file を黙って飛ばすので、順序と過不足をここで確かめる */
export function loadMigrations(directory: string): Migrations {
  const entries = readMigrationFiles({ migrationsFolder: directory }).map((migration) => ({
    hash: migration.hash,
    createdAt: migration.folderMillis,
  }));
  const journal = Journal.parse(
    JSON.parse(readFileSync(join(directory, 'meta/_journal.json'), 'utf8')),
  );
  const listed = new Set(journal.entries.map((entry) => `${entry.tag}.sql`));
  const files = readdirSync(directory).filter((name) => name.endsWith('.sql'));
  if (listed.size !== journal.entries.length || files.some((name) => !listed.has(name))) {
    throw new Error(`migration の file と journal が一致しません: ${directory}`);
  }
  if (entries.some((entry, i) => i > 0 && entry.createdAt <= (entries[i - 1]?.createdAt ?? 0))) {
    throw new Error(`migration の日時が順に並んでいません: ${directory}`);
  }
  const latest = entries.at(-1)?.createdAt;
  if (latest === undefined) throw new Error(`migration がありません: ${directory}`);
  return { directory, entries, latest };
}
