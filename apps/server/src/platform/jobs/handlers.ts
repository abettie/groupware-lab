// job の処理の定義。種類ごとに、完了の記録のしかたが違う(run.ts)
import type { ControlTx } from '../db/control.ts';
import type { TenantTx } from '../db/index.ts';
import type { EventSender } from '../events/index.ts';
import type { Mail } from '../mail/index.ts';
import type { ControlContext, TenantContext } from '../tenant/index.ts';
import type { JobData, JobDefinition, JobFields } from './define.ts';

export type ExternalJobContext = TenantContext & { readonly signal: AbortSignal };
export type ControlExternalJobContext = ControlContext & {
  readonly signal: AbortSignal;
  readonly events: EventSender;
};

/** 一覧にまとめられるように、run は method にして data の型を広げる */
export type TenantJobHandler<F extends JobFields = JobFields> =
  | {
      readonly kind: 'db';
      readonly job: JobDefinition<'tenant', F>;
      run(ctx: TenantContext, tx: TenantTx, data: Record<string, unknown>): Promise<void>;
    }
  | {
      readonly kind: 'mail';
      readonly job: JobDefinition<'tenant', F>;
      run(ctx: TenantContext, tx: TenantTx, data: Record<string, unknown>): Promise<Mail | null>;
    }
  | {
      readonly kind: 'external';
      readonly job: JobDefinition<'tenant', F>;
      run(ctx: ExternalJobContext, data: Record<string, unknown>): Promise<void>;
    };

export type ControlJobHandler<F extends JobFields = JobFields> =
  | {
      readonly kind: 'control';
      readonly job: JobDefinition<'control', F>;
      run(ctx: ControlContext, tx: ControlTx, data: Record<string, unknown>): Promise<void>;
    }
  | {
      readonly kind: 'control_mail';
      readonly job: JobDefinition<'control', F>;
      run(ctx: ControlContext, tx: ControlTx, data: Record<string, unknown>): Promise<Mail | null>;
    }
  | {
      readonly kind: 'control_external';
      readonly job: JobDefinition<'control', F>;
      run(ctx: ControlExternalJobContext, data: Record<string, unknown>): Promise<void>;
    };

/** DB だけを変える job。渡された tx で変更する */
export function handleJob<F extends JobFields>(
  job: JobDefinition<'tenant', F>,
  run: (ctx: TenantContext, tx: TenantTx, data: JobData<F>) => Promise<void>,
): TenantJobHandler<F> {
  return { kind: 'db', job, run };
}

/** 1 通のメールを送る job。送らないときは null を返す */
export function handleMailJob<F extends JobFields>(
  job: JobDefinition<'tenant', F>,
  run: (ctx: TenantContext, tx: TenantTx, data: JobData<F>) => Promise<Mail | null>,
): TenantJobHandler<F> {
  return { kind: 'mail', job, run };
}

/** メール以外の外部の通信。何度実行しても同じ結果になるように作る */
export function handleExternalJob<F extends JobFields>(
  job: JobDefinition<'tenant', F>,
  run: (ctx: ExternalJobContext, data: JobData<F>) => Promise<void>,
): TenantJobHandler<F> {
  return { kind: 'external', job, run };
}

export function handleControlJob<F extends JobFields>(
  job: JobDefinition<'control', F>,
  run: (ctx: ControlContext, tx: ControlTx, data: JobData<F>) => Promise<void>,
): ControlJobHandler<F> {
  return { kind: 'control', job, run };
}

/** 共通 DB の、1 通のメールを送る job。送らないときは null を返す */
export function handleControlMailJob<F extends JobFields>(
  job: JobDefinition<'control', F>,
  run: (ctx: ControlContext, tx: ControlTx, data: JobData<F>) => Promise<Mail | null>,
): ControlJobHandler<F> {
  return { kind: 'control_mail', job, run };
}

/** 共通 DB の、メール以外の外部の通信。何度実行しても同じ結果になるように作る */
export function handleControlExternalJob<F extends JobFields>(
  job: JobDefinition<'control', F>,
  run: (ctx: ControlExternalJobContext, data: JobData<F>) => Promise<void>,
): ControlJobHandler<F> {
  return { kind: 'control_external', job, run };
}
