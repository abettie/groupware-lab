import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { inject } from 'vitest';
import { openControlDb, type ControlDb } from '../../src/platform/db/control.ts';
import { clientConfig, tenantAppUser, tenantDatabaseName } from '../../src/platform/db/internal.ts';
import type { ControlJobHandler, TenantJobHandler } from '../../src/platform/jobs/index.ts';
import {
  bootstrap,
  createOpsEnvironment,
  provisionTenant,
  registerTenant,
  type OpsEnvironment,
} from '../../src/platform/ops/index.ts';
import { controlPasswordName, opsPasswordName } from '../../src/platform/secrets/index.ts';
import type { ObjectStore } from '../../src/platform/object-store/index.ts';
import {
  createTenantConnections,
  type TenantConnections,
  type TenantContext,
} from '../../src/platform/tenant/index.ts';
import { createMemorySecretStore, type MemorySecretStore } from './secrets.ts';
import { silentLog, testContext } from './context.ts';
import { testObjectStore } from './object-store.ts';

const appDirectory = fileURLToPath(new URL('../..', import.meta.url));

export interface Login {
  user: string;
  password: string;
  database: string;
}

export interface TestTenant {
  id: string;
  code: string;
  database: string;
  appUser: string;
  /** ops 用の user でのテナント DB への接続。準備と、結果の確認に使う */
  ops: pg.Client;
  /** 本番と同じ接続管理から context を得る */
  open(): Promise<TenantContext>;
}

/** 本番と同じ bootstrap で作った、test file ごとの環境 */
export interface TestCluster {
  env: OpsEnvironment & { secrets: MemorySecretStore };
  master: { user: string; password: string };
  control: ControlDb;
  /** pool を分けた共通 DB の接続。close でまとめて閉じる */
  openControl(max: number): ControlDb;
  connections: TenantConnections;
  /** pool の大きさなどを変えた接続管理。close でまとめて閉じる */
  createConnections(options?: {
    poolMax?: number;
    requiredSchemaVersion?: number;
  }): TenantConnections;
  /** 生の接続。close でまとめて閉じる */
  connect(login: Login): Promise<pg.Client>;
  /** ops 用の user での接続 */
  ops(database: string): Promise<pg.Client>;
  /** 本番と同じ手順(登録 → provisionTenant)でテナントを作る */
  addTenant(): Promise<TestTenant>;
  close(): Promise<void>;
}

export interface TestJobs {
  tenant?: readonly TenantJobHandler[];
  control?: readonly ControlJobHandler[];
}

/** user と DB の名前はほかの file と重ならない。消すのは global-setup の後片付け */
export async function createTestCluster(
  jobs: TestJobs = {},
  objectStore: ObjectStore = testObjectStore,
): Promise<TestCluster> {
  const { server, master, prefix } = inject('database');
  const name = `${prefix}_${randomBytes(4).toString('hex')}`;
  const secrets = createMemorySecretStore();
  const env = {
    ...(await createOpsEnvironment({
      server,
      secrets,
      appDirectory,
      log: silentLog,
      jobs: {
        tenant: jobs.tenant?.map(({ job }) => job) ?? [],
        control: jobs.control?.map(({ job }) => job) ?? [],
      },
      names: {
        opsUser: `${name}_ops`,
        controlDatabase: `${name}_control`,
        controlAppUser: `${name}_control_app`,
      },
    })),
    secrets,
  };
  await bootstrap(env, master);

  const password = async (secretName: string) => (await secrets.get(secretName)) ?? '';
  const controls: ReturnType<typeof openControlDb>[] = [];
  const openControl = (max: number) => {
    const opened = openControlDb({
      server,
      names: env.names,
      password: () => password(controlPasswordName),
      max,
    });
    controls.push(opened);
    return opened.db;
  };
  const control = openControl(2);
  const managers: TenantConnections[] = [];
  const clients: pg.Client[] = [];
  const opsClients = new Map<string, pg.Client>();

  const createConnections: TestCluster['createConnections'] = (options = {}) => {
    const manager = createTenantConnections({
      control,
      server,
      secrets,
      objectStore,
      poolMax: options.poolMax ?? 2,
      requiredSchemaVersion: options.requiredSchemaVersion ?? env.migrations.tenant.latest,
    });
    managers.push(manager);
    return manager;
  };
  const connections = createConnections();

  async function connect(login: Login) {
    const client = new pg.Client(clientConfig(server, login));
    client.on('error', () => {});
    await client.connect();
    clients.push(client);
    return client;
  }

  async function ops(database: string) {
    let client = opsClients.get(database);
    if (!client) {
      const login = { user: env.names.opsUser, password: await password(opsPasswordName) };
      client = await connect({ ...login, database });
      opsClients.set(database, client);
    }
    return client;
  }

  return {
    env,
    master,
    control,
    openControl,
    connections,
    createConnections,
    connect,
    ops,
    async addTenant() {
      const code = `t-${randomBytes(6).toString('hex')}`;
      const id = await registerTenant(env, { code, name: `Test ${code}` });
      await provisionTenant(env, id);
      const database = tenantDatabaseName(id);
      return {
        id,
        code,
        database,
        appUser: tenantAppUser(id),
        ops: await ops(database),
        open: () => connections.open(id, testContext()),
      };
    },
    async close() {
      await Promise.all(managers.map((manager) => manager.close()));
      await Promise.all(controls.map((opened) => opened.close()));
      await Promise.all(clients.map((client) => client.end()));
    },
  };
}

/** テナントを count 件持つ環境。使い終わったら close する */
export async function createTestTenants(
  count: number,
  jobs: TestJobs = {},
  objectStore?: ObjectStore,
): Promise<TestCluster & { tenants: TestTenant[] }> {
  const cluster = await createTestCluster(jobs, objectStore);
  const tenants: TestTenant[] = [];
  for (let i = 0; i < count; i++) tenants.push(await cluster.addTenant());
  return { ...cluster, tenants };
}
