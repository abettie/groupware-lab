import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { AppPool } from '../db/internal.ts';
import { createControlDb, createTenantDb } from '../db/internal.ts';
import type { TenantDb } from '../db/index.ts';
import { createLogger } from '../log/index.ts';
import { buildTenantContext } from './build-context.ts';
import { createPublicContext } from './context.ts';

const pool: AppPool = {
  connect: () => Promise.reject(new Error('接続しない')),
  end: () => Promise.resolve(),
};
const log = createLogger({ service: 'test', destination: { write: () => undefined } });
const base = createPublicContext({ now: new Date(0), log });
const tenant = { id: randomUUID(), code: 'alpha', name: 'Alpha' };

describe('buildTenantContext', () => {
  it('同じテナントの db だけを受け付ける', () => {
    const db = createTenantDb(pool, tenant.id);
    expect(buildTenantContext(base, tenant, db).db).toBe(db);

    for (const other of [createTenantDb(pool, randomUUID()), createControlDb(pool)]) {
      expect(() => buildTenantContext(base, tenant, other as TenantDb)).toThrow('一致しません');
    }
  });
});
