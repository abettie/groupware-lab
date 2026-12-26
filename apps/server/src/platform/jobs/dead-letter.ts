// 失敗用の queue の確認と、元の queue への戻し(ops)
import { describeError } from '../log/describe-error.ts';
import { DEAD_LETTER, withBoss, type ExecuteSql } from './boss.ts';
import { assertQueueDefinitions } from './queue-check.ts';

export interface DeadJob {
  jobName: string;
  jobId: string;
  failedAt: string;
  errorName: string;
  errorCode: string | null;
}

/** payload は読まない。error は name と code だけを、形を確かめて返す */
export async function listDeadJobs(executeSql: ExecuteSql, limit = 100): Promise<DeadJob[]> {
  const { rows } = await executeSql(
    `SELECT source_name, source_id, created_on,
       COALESCE(source_output, output)->>'name' AS error_name,
       COALESCE(source_output, output)->>'code' AS error_code
     FROM pgboss.job WHERE name = $1 ORDER BY created_on DESC LIMIT $2`,
    [DEAD_LETTER, limit],
  );
  return (rows as Record<string, unknown>[]).map((row) => {
    const error = Object.assign(new Error(), { code: row['error_code'] });
    error.name = typeof row['error_name'] === 'string' ? row['error_name'] : 'Error';
    const { name, code } = describeError(error);
    return {
      jobName: String(row['source_name']),
      jobId: String(row['source_id']),
      failedAt: (row['created_on'] as Date).toISOString(),
      errorName: name,
      errorCode: code ?? null,
    };
  });
}

const BATCH = 1000;

/** 戻した件数を返す。job は新しい ID で、試行の回数を 0 にして登録し直される */
export async function redriveDeadJobs(executeSql: ExecuteSql, jobName?: string): Promise<number> {
  await assertQueueDefinitions(executeSql);
  return withBoss(executeSql, async (boss) => {
    let total = 0;
    for (;;) {
      const moved = await boss.redrive(DEAD_LETTER, {
        limit: BATCH,
        ...(jobName !== undefined && { sourceName: jobName }),
      });
      total += moved;
      if (moved < BATCH) return total;
    }
  });
}
