import {
  pgTable,
  type PgColumnBuilderBase,
  type PgTableExtraConfigValue,
  type PgTableFn,
} from 'drizzle-orm/pg-core';

/** table の区分と、テナント用(共通 DB では共通 DB 用)の user の権限(data-model.md 3.3) */
export const privileges = {
  entity: 'SELECT, INSERT, UPDATE',
  relation: 'SELECT, INSERT, UPDATE, DELETE',
  ephemeral: 'SELECT, INSERT, UPDATE, DELETE',
  appendOnly: 'SELECT, INSERT',
  readOnly: 'SELECT',
} as const;

export type TableClass = keyof typeof privileges;
export type Placement = 'tenant' | 'control';
export interface Classification {
  placement: Placement;
  tableClass: TableClass;
}

const classified = new WeakMap<object, Classification>();

export function classificationOf(table: object): Classification | undefined {
  return classified.get(table);
}

type Columns = Record<string, PgColumnBuilderBase>;
type Extra = Parameters<typeof pgTable<string, Columns>>[2];

function factory(placement: Placement, tableClass: TableClass): PgTableFn {
  const create = (
    name: string,
    columns: Columns,
    extra?: (self: Parameters<NonNullable<Extra>>[0]) => PgTableExtraConfigValue[],
  ) => {
    const table = pgTable(name, columns, extra);
    classified.set(table, { placement, tableClass });
    return table;
  };
  // 型の推論は pgTable と同じにする
  return create as PgTableFn;
}

function factories(placement: Placement): Record<TableClass, PgTableFn> {
  return {
    entity: factory(placement, 'entity'),
    relation: factory(placement, 'relation'),
    ephemeral: factory(placement, 'ephemeral'),
    appendOnly: factory(placement, 'appendOnly'),
    readOnly: factory(placement, 'readOnly'),
  };
}

export const tenantTable = factories('tenant');
export const controlTable = factories('control');
