// テナント DB と共通 DB の監査ログで、同じ列と制約にする
import { sql, type SQL } from 'drizzle-orm';
import { check, index, inet, jsonb, text, uuid, type PgColumn } from 'drizzle-orm/pg-core';
import { createdAt, idColumn, instant } from '../db/index.ts';

export function auditColumns<const A extends readonly [string, ...string[]]>(actorTypes: A) {
  return {
    id: idColumn(),
    occurredAt: instant('occurred_at').notNull(),
    createdAt: createdAt(),
    actorType: text('actor_type', { enum: actorTypes }).notNull(),
    actorId: uuid('actor_id'),
    // 操作名は機能の追加で増えるので、値の CHECK を付けない
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: uuid('target_id'),
    detail: jsonb('detail').notNull().default({}),
    requestId: uuid('request_id').notNull(),
    ipAddress: inet('ip_address'),
  };
}

type AuditTable = Record<
  'id' | 'occurredAt' | 'actorId' | 'action' | 'targetType' | 'targetId' | 'detail',
  PgColumn
>;

/** actorTypes は actor_type の値の条件、isPerson は actor_id が必要な actor_type の条件 */
export function auditConstraints(name: string, table: AuditTable, actorTypes: SQL, isPerson: SQL) {
  return [
    check(`${name}_actor_type_ck`, actorTypes),
    check(`${name}_actor_id_ck`, sql`(${isPerson}) = (${table.actorId} IS NOT NULL)`),
    check(`${name}_action_ck`, sql`${table.action} ~ '^[a-z][a-z_]*[.][a-z][a-z_]*$'`),
    check(`${name}_target_ck`, sql`${table.targetId} IS NULL OR ${table.targetType} IS NOT NULL`),
    check(`${name}_detail_ck`, sql`jsonb_typeof(${table.detail}) = 'object'`),
    index(`${name}_occurred_at_ix`).on(table.occurredAt, table.id),
  ];
}
