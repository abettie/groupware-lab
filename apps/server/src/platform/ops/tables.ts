import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { classificationOf, type Placement, type TableClass } from '../db/internal.ts';

/** table 名と区分 */
export type TableClasses = ReadonlyMap<string, TableClass>;

const FILE_NAMES = { tenant: 'schema', control: 'control-schema' } as const;

/** table の定義の file(schema.ts か、schema/ の中)から、区分の一覧を作る */
export async function loadTableClasses(
  srcDirectory: string,
  placement: Placement,
): Promise<TableClasses> {
  const name = FILE_NAMES[placement];
  const files = readdirSync(srcDirectory, { recursive: true, encoding: 'utf8' })
    .map((file) => join(srcDirectory, file))
    .filter((file) => {
      const parts = relative(srcDirectory, file).split(sep);
      const base = parts.at(-1) ?? '';
      if (base === `${name}.ts`) return true;
      return (
        parts.slice(0, -1).includes(name) && base.endsWith('.ts') && !base.endsWith('.test.ts')
      );
    })
    .sort();

  const tables = new Map<string, PgTable>();
  const classes = new Map<string, TableClass>();
  for (const file of files) {
    const module = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
    for (const value of Object.values(module)) {
      if (!is(value, PgTable)) continue;
      const table = getTableName(value);
      const classification = classificationOf(value);
      if (classification?.placement !== placement) {
        throw new Error(`${table} は ${placement}Table で定義してください(${file})`);
      }
      if ((tables.get(table) ?? value) !== value) {
        throw new Error(`table の名前が重複しています: ${table}`);
      }
      tables.set(table, value);
      classes.set(table, classification.tableClass);
    }
  }
  return classes;
}
