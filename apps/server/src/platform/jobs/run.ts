// job の 1 回の実行。pg-boss に依存しない(分離テストからも呼ぶ)
import type { ControlTx } from '../db/control.ts';
import type { TenantTx } from '../db/index.ts';
import type { Mailer } from '../mail/index.ts';
import type { ControlContext, TenantContext } from '../tenant/index.ts';
import { parseJobData } from './define.ts';
import type { ControlJobHandler, TenantJobHandler } from './handlers.ts';

export interface TenantRunOptions {
  mailer: Mailer;
  signal: AbortSignal;
  /** 業務の変更と同じ transaction で、job の完了を記録する */
  complete?: (tx: TenantTx) => Promise<void>;
}

export async function runTenantJob(
  handler: TenantJobHandler,
  ctx: TenantContext,
  payload: unknown,
  { mailer, signal, complete }: TenantRunOptions,
): Promise<void> {
  const data = parseJobData(handler.job, payload);
  switch (handler.kind) {
    case 'db':
      await ctx.db.transaction(async (tx) => {
        await handler.run(ctx, tx, data);
        await complete?.(tx);
      });
      return;
    case 'mail': {
      const message = await ctx.db.transaction((tx) => handler.run(ctx, tx, data));
      // 打ち切られた実行は送らない。再試行が送る
      signal.throwIfAborted();
      if (message) await mailer.send(message);
      return;
    }
    case 'external':
      await handler.run(Object.freeze({ ...ctx, signal }), data);
  }
}

export async function runControlJob(
  handler: ControlJobHandler,
  ctx: ControlContext,
  payload: unknown,
  { complete }: { complete?: (tx: ControlTx) => Promise<void> } = {},
): Promise<void> {
  const data = parseJobData(handler.job, payload);
  await ctx.control.transaction(async (tx) => {
    await handler.run(ctx, tx, data);
    await complete?.(tx);
  });
}
