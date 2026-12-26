// SQL の文字列を送る口。pg-boss に渡すためだけのもので、platform/jobs だけが使う
import type pg from 'pg';
import type { ControlDb, ControlTx, TenantDb, TenantTx } from './scoped-types.ts';
import { senderOf } from './scoped-db.ts';

export type RawExecutor = (text: string, values?: unknown[]) => Promise<pg.QueryResult>;

/** db と tx の守り(transaction の中の db、終了した tx)は、そのまま効く。複数文なら結果は配列になる */
export function rawExecutor(target: TenantDb | TenantTx | ControlDb | ControlTx): RawExecutor {
  const send = senderOf(target);
  return (text, values) => send({ text }, values);
}
