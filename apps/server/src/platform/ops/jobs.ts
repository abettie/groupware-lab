// queue の反映と、失敗した job の確認と戻し。ops の接続を使う
import type pg from 'pg';
import { recordControlAudit } from '../audit/index.ts';
import { isTenantId, tenantDatabaseName } from '../db/internal.ts';
import { listDeadJobs, redriveDeadJobs, type DeadJob, type ExecuteSql } from '../jobs/index.ts';
import { withOps } from './connect.ts';
import { withOpsControl } from './context.ts';
import type { OpsEnvironment } from './environment.ts';

export const sqlOf =
  (client: pg.Client): ExecuteSql =>
  (text, values) =>
    client.query(text, values);

/** 対象は control かテナント ID */
export const CONTROL_TARGET = 'control';

async function jobTargets(env: OpsEnvironment): Promise<{ target: string; database: string }[]> {
  const result = await withOps(env, env.names.controlDatabase, (client) =>
    client.query<{ id: string }>(
      `SELECT id FROM public.tenants WHERE status IN ('active', 'suspended')
       ORDER BY created_at, id`,
    ),
  );
  return [
    { target: CONTROL_TARGET, database: env.names.controlDatabase },
    ...result.rows.map(({ id }) => ({ target: id, database: tenantDatabaseName(id) })),
  ];
}

/** DB ごとの、失敗用の queue の job */
export async function deadJobs(env: OpsEnvironment) {
  const all: { target: string; jobs: DeadJob[] }[] = [];
  for (const { target, database } of await jobTargets(env)) {
    const jobs = await withOps(env, database, (client) => listDeadJobs(sqlOf(client)));
    all.push({ target, jobs });
  }
  return all;
}

export async function redriveJobs(
  env: OpsEnvironment,
  target: string,
  jobName?: string,
): Promise<number> {
  if (target !== CONTROL_TARGET && !isTenantId(target)) {
    throw new Error('対象には control かテナント ID を指定してください');
  }
  const found = (await jobTargets(env)).find((candidate) => candidate.target === target);
  if (!found) throw new Error('テナントがありません');
  const count = await withOps(env, found.database, (client) =>
    redriveDeadJobs(sqlOf(client), jobName),
  );
  await withOpsControl(env, (ctx) =>
    ctx.control.transaction((tx) =>
      recordControlAudit(ctx, tx, {
        action: 'ops.jobs_redriven',
        targetId: target === CONTROL_TARGET ? null : target,
        detail: { count },
        actor: 'ops',
      }),
    ),
  );
  return count;
}
