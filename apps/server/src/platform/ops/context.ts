// アプリと同じ共通 DB の context。監査ログの記録と job の登録に使う
import { systemClock } from '../clock/index.ts';
import { createAppPool, createControlDb } from '../db/internal.ts';
import { createPublicContext, type ControlContext } from '../tenant/index.ts';
import { opsPassword } from './connect.ts';
import type { OpsEnvironment } from './environment.ts';

/** ops 用の user の接続で実行する。1 回の実行の request ID は 1 つ */
export async function withOpsControl<T>(
  env: OpsEnvironment,
  run: (ctx: ControlContext) => Promise<T>,
): Promise<T> {
  const password = await opsPassword(env);
  const pool = createAppPool({
    server: env.server,
    user: env.names.opsUser,
    database: env.names.controlDatabase,
    password: () => Promise.resolve(password),
    max: 1,
  });
  try {
    const base = createPublicContext({ now: systemClock(), log: env.log });
    return await run(Object.freeze({ ...base, control: createControlDb(pool) }));
  } finally {
    await pool.end();
  }
}
