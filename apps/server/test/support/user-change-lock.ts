// ロールの変更と無効化が共有する lock(lockUserChange)を、テストが先に取って request を待たせる
import type pg from 'pg';
import { expect } from 'vitest';
import { opsPasswordName } from '../../src/platform/secrets/index.ts';
import type { TestCluster, TestTenant } from './cluster.ts';

/** 別の接続で、テナントの lock を先に取る。COMMIT で放す */
export async function holdUserChangeLock(
  cluster: TestCluster,
  tenant: TestTenant,
): Promise<pg.Client> {
  const password = (await cluster.env.secrets.get(opsPasswordName)) ?? '';
  const holder = await cluster.connect({
    user: cluster.env.names.opsUser,
    password,
    database: tenant.database,
  });
  await holder.query('BEGIN');
  await holder.query(`SELECT pg_advisory_xact_lock(hashtext('groupware-lab:user-change'))`);
  return holder;
}

/** count 件の request が lock を待つまで待つ */
export async function waitForLockWaiters(holder: pg.Client, count: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const result = await holder.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM pg_locks
           WHERE locktype = 'advisory' AND NOT granted
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        );
        return result.rows[0]?.count;
      },
      { timeout: 10_000 },
    )
    .toBe(count);
}
