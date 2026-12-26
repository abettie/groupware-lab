import type pg from 'pg';
import { applyGrants } from './grants.ts';
import { inspect } from './inspect.ts';
import { applyPgbossGrants } from './pgboss-grants.ts';
import type { TableClasses } from './tables.ts';

/** 権限の付与と検査を 1 つの transaction で行う。違反があれば何も変えずに throw */
export async function secureDatabase(
  client: pg.Client,
  options: {
    appUser: string;
    opsUser: string;
    tables: TableClasses;
    /** 検査に通ったときだけ、同じ transaction で実行する */
    onPassed?: () => Promise<unknown>;
  },
): Promise<void> {
  await client.query('BEGIN');
  try {
    await applyGrants(client, options.appUser, options.tables);
    await applyPgbossGrants(client, options.appUser);
    const violations = await inspect(client, options);
    if (violations.length > 0) {
      throw new Error(`DB の検査に通りません: ${violations.join(' / ')}`);
    }
    await options.onPassed?.();
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
