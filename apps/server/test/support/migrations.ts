import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface ExtraMigration {
  tag: string;
  when: number;
  sql: string;
}

interface Journal {
  entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
}

/** migration の directory を一時的な場所に写し、file を足して日時の順に並べる */
export function copyMigrations(directory: string, extra: ExtraMigration[] = []): string {
  const copy = mkdtempSync(join(tmpdir(), 'gwt-migrations-'));
  cpSync(directory, copy, { recursive: true });
  const file = join(copy, 'meta/_journal.json');
  const journal = JSON.parse(readFileSync(file, 'utf8')) as Journal;
  for (const { tag, when, sql } of extra) {
    writeFileSync(join(copy, `${tag}.sql`), sql);
    journal.entries.push({ idx: 0, version: '7', when, tag, breakpoints: true });
  }
  journal.entries.sort((a, b) => a.when - b.when);
  writeFileSync(file, JSON.stringify(journal));
  return copy;
}
