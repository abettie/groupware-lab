import { eq } from 'drizzle-orm';
import type pg from 'pg';
import type { DbServer } from '../config/index.ts';
import type { ControlDb } from '../db/control.ts';
import type { TenantDb } from '../db/index.ts';
import {
  createAppPool,
  createTenantDb,
  isTenantId,
  tenantAppUser,
  tenantDatabaseName,
  type AppPool,
} from '../db/internal.ts';
import type { ObjectStore } from '../object-store/index.ts';
import { tenantPasswordName, type SecretReader } from '../secrets/index.ts';
import { buildTenantContext } from './build-context.ts';
import type { PublicContext, TenantContext } from './context.ts';
import { tenants } from './control-schema.ts';
import { TenantUnavailableError } from './unavailable.ts';

export interface TenantConnectionsOptions {
  control: ControlDb;
  server: DbServer;
  secrets: SecretReader;
  objectStore: ObjectStore;
  /** テナントごとの接続の上限 */
  poolMax: number;
  /** この code が必要とする migration の日時 */
  requiredSchemaVersion: number;
}

export interface TenantConnections {
  /** base は認証の前の context。now、request、log を引き継ぐ */
  open(tenantId: string, base: PublicContext): Promise<TenantContext>;
  close(): Promise<void>;
}

interface ExpectedDatabase {
  tenantId: string;
  /** 接続している DB user */
  user: string;
  requiredSchemaVersion: number;
}

interface Entry {
  pool: AppPool;
  db: TenantDb;
  /** 照合に通った接続を 1 回でも作ったか */
  verified: boolean;
}

/** 接続先の DB が、このテナントのものであることを確かめる */
export async function verifyTenantDatabase(
  client: pg.ClientBase,
  { tenantId, user, requiredSchemaVersion }: ExpectedDatabase,
) {
  const result = await client
    .query<{ user: string; database: string; tenant_id: string; schema_version: string | null }>(
      `SELECT current_user AS "user", current_database() AS "database", tenant_id, schema_version
       FROM public.tenant_info LIMIT 2`,
    )
    .catch((error: unknown) => {
      // table か権限がない。ops が最後まで通っていない
      const code = (error as { code?: unknown }).code;
      if (code === '42P01' || code === '42501' || code === '42703') {
        throw new TenantUnavailableError('schema_outdated', { cause: error });
      }
      throw error;
    });
  const [row, ...rest] = result.rows;
  if (
    !row ||
    rest.length > 0 ||
    row.tenant_id !== tenantId ||
    row.user !== user ||
    row.database !== tenantDatabaseName(tenantId)
  ) {
    throw new TenantUnavailableError('identity_mismatch');
  }
  if (row.schema_version === null || Number(row.schema_version) < requiredSchemaVersion) {
    throw new TenantUnavailableError('schema_outdated');
  }
}

export function createTenantConnections(options: TenantConnectionsOptions): TenantConnections {
  const { control, server, secrets, objectStore, poolMax, requiredSchemaVersion } = options;
  const entries = new Map<string, Entry>();
  let closed = false;

  function createEntry(tenantId: string): Entry {
    const appPool = createAppPool({
      server,
      user: tenantAppUser(tenantId),
      database: tenantDatabaseName(tenantId),
      max: poolMax,
      password: async () => {
        const password = await secrets.get(tenantPasswordName(tenantId));
        if (password === undefined) throw new Error('テナントの password がありません');
        return password;
      },
      verify: (client) =>
        verifyTenantDatabase(client, {
          tenantId,
          user: tenantAppUser(tenantId),
          requiredSchemaVersion,
        }),
    });
    const pool: AppPool = {
      async connect() {
        try {
          return await appPool.connect();
        } catch (error) {
          if (error instanceof TenantUnavailableError) throw error;
          throw new TenantUnavailableError('connection_failed', { cause: error });
        }
      },
      end: () => appPool.end(),
    };
    return { pool, db: createTenantDb(pool, tenantId), verified: false };
  }

  function discard(tenantId: string) {
    const entry = entries.get(tenantId);
    entries.delete(tenantId);
    // 貸し出し中の接続は、戻った後に閉じられる。待たない
    entry?.pool.end().catch(() => {});
  }

  return {
    async open(tenantId, base) {
      // ほかのテナントの user などを引き継がない
      if ('tenant' in base || 'user' in base) {
        throw new Error('テナントが決まった context は base にできません');
      }
      if (!isTenantId(tenantId)) throw new TenantUnavailableError('not_found');
      // 停止をすぐに反映するため、毎回共通 DB で確かめる
      const [tenant] = await control
        .select({ status: tenants.status, code: tenants.code, name: tenants.name })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      if (tenant?.status !== 'active') {
        discard(tenantId);
        throw new TenantUnavailableError(tenant?.status ?? 'not_found');
      }
      if (closed) throw new Error('接続管理は終了しています');

      // ここから set まで await を挟まず、pool を二重に作らない
      let entry = entries.get(tenantId);
      if (!entry) {
        entry = createEntry(tenantId);
        entries.set(tenantId, entry);
      }
      if (!entry.verified) {
        (await entry.pool.connect()).release();
        entry.verified = true;
      }
      const ref = { id: tenantId, code: tenant.code, name: tenant.name };
      return buildTenantContext(base, ref, entry.db, objectStore);
    },

    async close() {
      closed = true;
      const pools = [...entries.values()].map((entry) => entry.pool);
      entries.clear();
      await Promise.all(pools.map((pool) => pool.end()));
    },
  };
}
