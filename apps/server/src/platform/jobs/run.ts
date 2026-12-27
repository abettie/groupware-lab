// job の 1 回の実行。pg-boss に依存しない(分離テストからも呼ぶ)
import type { ControlTx } from '../db/control.ts';
import type { TenantTx } from '../db/index.ts';
import type { EventSender } from '../events/index.ts';
import type { Mail, Mailer } from '../mail/index.ts';
import type { ControlContext, TenantContext } from '../tenant/index.ts';
import { parseJobData } from './define.ts';
import type { ControlJobHandler, TenantJobHandler } from './handlers.ts';

interface MailOptions {
  mailer: Mailer;
  signal: AbortSignal;
}

export interface TenantRunOptions extends MailOptions {
  /** 業務の変更と同じ transaction で、job の完了を記録する */
  complete?: (tx: TenantTx) => Promise<void>;
}

export interface ControlRunOptions extends MailOptions {
  events: EventSender;
  complete?: (tx: ControlTx) => Promise<void>;
}

/** tx を commit してから送る */
async function sendAfterCommit(
  build: Promise<Mail | null>,
  { mailer, signal }: MailOptions,
): Promise<void> {
  const message = await build;
  // 打ち切られた実行は送らない。再試行が送る
  signal.throwIfAborted();
  if (message) await mailer.send(message);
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
    case 'mail':
      await sendAfterCommit(
        ctx.db.transaction((tx) => handler.run(ctx, tx, data)),
        { mailer, signal },
      );
      return;
    case 'external':
      await handler.run(Object.freeze({ ...ctx, signal }), data);
  }
}

export async function runControlJob(
  handler: ControlJobHandler,
  ctx: ControlContext,
  payload: unknown,
  { mailer, events, signal, complete }: ControlRunOptions,
): Promise<void> {
  const data = parseJobData(handler.job, payload);
  switch (handler.kind) {
    case 'control':
      await ctx.control.transaction(async (tx) => {
        await handler.run(ctx, tx, data);
        await complete?.(tx);
      });
      return;
    case 'control_mail':
      await sendAfterCommit(
        ctx.control.transaction((tx) => handler.run(ctx, tx, data)),
        { mailer, signal },
      );
      return;
    case 'control_external':
      await handler.run(Object.freeze({ ...ctx, signal, events }), data);
  }
}
