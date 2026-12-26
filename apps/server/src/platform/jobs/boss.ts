// pg-boss の共通の設定。接続は、こちらの executor を通す(pg-boss に pool を作らせない)
import { PgBoss, type ConstructorOptions } from 'pg-boss';

export type ExecuteSql = (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }>;

export const SCHEMA = 'pgboss';
/** 再試行の上限を超えた job を移す queue */
export const DEAD_LETTER = 'dead_letter';

/** schema は migration で作る。timer は、指定しなければ持たない */
export function createBoss(executeSql: ExecuteSql, options: ConstructorOptions = {}): PgBoss {
  return new PgBoss({
    db: { executeSql },
    schema: SCHEMA,
    migrate: false,
    createSchema: false,
    supervise: false,
    schedule: false,
    registerInstance: false,
    reindex: false,
    monitorVacuum: false,
    persistWarnings: false,
    openTelemetry: { enabled: false },
    ...options,
  });
}

/** 1 回の操作のために使う。timer を残さない */
export async function withBoss<T>(executeSql: ExecuteSql, run: (boss: PgBoss) => Promise<T>) {
  const boss = createBoss(executeSql);
  boss.on('error', () => {});
  try {
    await boss.start();
    return await run(boss);
  } finally {
    await boss.stop({ close: false, graceful: false });
  }
}
