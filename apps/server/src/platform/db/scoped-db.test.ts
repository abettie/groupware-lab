import type { SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { AppPool } from './app-pool.ts';
import { createTenantDb } from './scoped-db.ts';
import type { TenantDb } from './scoped-types.ts';

/** 型の確認だけで、実行しない */
export function typeErrors(db: TenantDb, text: string) {
  // @ts-expect-error execute に文字列は渡せない
  void db.execute(text);
}

describe('execute', () => {
  const pool: AppPool = {
    connect: () => Promise.reject(new Error('接続しない')),
    end: () => Promise.resolve(),
  };
  const db = createTenantDb(pool, '00000000-0000-4000-8000-000000000000');

  it.each(['SELECT 1', undefined, { getSQL: () => 'SELECT 1' }])(
    '型を無視して %j を渡しても拒否する',
    (value) => {
      expect(() => db.execute(value as unknown as SQL)).toThrow('sql`…` だけ');
    },
  );
});
