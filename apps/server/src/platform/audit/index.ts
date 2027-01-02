// 監査ログの記録(docs/design/auth-and-permissions.md 7 章)。業務の変更と同じ tx で呼ぶ
import { controlAuditActions, tenantAuditActions } from '@groupware-lab/contract/audit';
import {
  auditEntrySchema,
  type AuditActions,
  type AuditEntry,
} from '@groupware-lab/contract/common/audit';
import { afterCommit } from '../db/commit.ts';
import { assertControlTx, assertSystemContext, type ControlTx } from '../db/control.ts';
import { assertSameTenant, type TenantTx } from '../db/index.ts';
import type {
  ControlContext,
  PublicContext,
  SystemContext,
  TenantContext,
  UserContext,
} from '../tenant/index.ts';
import { controlAuditLogs } from './control-schema.ts';
import { auditLogs } from './schema.ts';

export { findAuditDetail, recentAuditTimes } from './query.ts';

/** 認証した人がいない処理の、操作した人 */
type Actor = 'system' | 'ops' | 'anonymous';
const actors: ReadonlySet<unknown> = new Set<Actor>(['system', 'ops', 'anonymous']);

type TenantEntry = AuditEntry<typeof tenantAuditActions>;
type ControlEntry = AuditEntry<typeof controlAuditActions>;

/** request ごとの、commit した操作名 */
const recorded = new WeakMap<PublicContext['request'], Set<string>>();

export function recordedActions(request: PublicContext['request']): ReadonlySet<string> {
  return recorded.get(request) ?? new Set();
}

function remember(request: PublicContext['request'], action: string): void {
  recorded.set(request, (recorded.get(request) ?? new Set()).add(action));
}

/** 一覧のとおりに検証した値を返す。error の message には、値を入れない */
function parseEntry(actions: AuditActions, entry: { action: string; actor?: unknown }) {
  const { action, ...rest } = entry;
  // actor は別に検証する
  delete rest.actor;
  const definition = Object.hasOwn(actions, action) ? actions[action] : undefined;
  if (!definition) throw new Error('監査ログの一覧にない操作です');
  const result = auditEntrySchema(definition).safeParse(rest);
  if (!result.success) throw new Error(`監査ログの内容が正しくありません: ${action}`);
  const { targetId, detail } = result.data as { targetId?: string | null; detail: object };
  return { action, targetType: definition.target, targetId: targetId ?? null, detail };
}

/** 認証した人がいれば、その人。いなければ、指定された actor */
function actorOf<P extends string>(
  person: { readonly id: string } | undefined,
  personType: P,
  entry: { actor?: unknown },
) {
  if (person) {
    if ('actor' in entry) throw new Error('認証した人がいる処理では、actor を指定できません');
    return { actorType: personType, actorId: person.id };
  }
  if (!actors.has(entry.actor)) throw new Error('監査ログの actor を指定してください');
  return { actorType: entry.actor as Actor, actorId: null };
}

const requestColumns = ({ now, request }: PublicContext) => ({
  occurredAt: now,
  requestId: request.id,
  ipAddress: request.ipAddress,
});

/** 記録の ID を返す */
export function recordAudit(
  ctx: UserContext,
  tx: TenantTx,
  entry: TenantEntry & { readonly actor?: never },
): Promise<string>;
export function recordAudit(
  ctx: TenantContext & { readonly user?: never },
  tx: TenantTx,
  entry: TenantEntry & { readonly actor: Actor },
): Promise<string>;
export async function recordAudit(
  ctx: TenantContext & { readonly user?: UserContext['user'] },
  tx: TenantTx,
  entry: TenantEntry & { readonly actor?: Actor },
): Promise<string> {
  assertSameTenant(ctx, tx);
  const actor = actorOf('user' in ctx ? ctx.user : undefined, 'user', entry);
  const values = parseEntry(tenantAuditActions, entry);
  const [row] = await tx
    .insert(auditLogs)
    .values({ ...values, ...actor, ...requestColumns(ctx) })
    .returning({ id: auditLogs.id });
  if (!row) throw new Error('監査ログを記録できません');
  // rollback した記録は数えない
  afterCommit(tx, () => {
    remember(ctx.request, values.action);
  });
  return row.id;
}

export function recordControlAudit(
  ctx: SystemContext,
  tx: ControlTx,
  entry: ControlEntry & { readonly actor?: never },
): Promise<void>;
export function recordControlAudit(
  ctx: ControlContext & { readonly systemAdmin?: never },
  tx: ControlTx,
  entry: ControlEntry & { readonly actor: Actor },
): Promise<void>;
export async function recordControlAudit(
  ctx: ControlContext & { readonly systemAdmin?: SystemContext['systemAdmin'] },
  tx: ControlTx,
  entry: ControlEntry & { readonly actor?: Actor },
): Promise<void> {
  assertControlTx(tx);
  // systemAdmin と control の差し替えは使わない
  if ('systemAdmin' in ctx) assertSystemContext(ctx);
  const person = 'systemAdmin' in ctx ? ctx.systemAdmin : undefined;
  const actor = actorOf(person, 'system_admin', entry);
  const values = parseEntry(controlAuditActions, entry);
  await tx.insert(controlAuditLogs).values({ ...values, ...actor, ...requestColumns(ctx) });
  // rollback した記録は数えない
  afterCommit(tx, () => {
    remember(ctx.request, values.action);
  });
}
