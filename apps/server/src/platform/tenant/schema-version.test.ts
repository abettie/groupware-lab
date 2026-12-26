import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadTenantSchemaVersion } from './index.ts';

describe('loadTenantSchemaVersion', () => {
  it('テナント DB の最後の migration の日時を返す', () => {
    const appDirectory = fileURLToPath(new URL('../../..', import.meta.url));
    const journal = JSON.parse(
      readFileSync(`${appDirectory}/migrations/tenant/meta/_journal.json`, 'utf8'),
    ) as { entries: { when: number }[] };
    expect(loadTenantSchemaVersion(appDirectory)).toBe(journal.entries.at(-1)?.when);
  });
});
