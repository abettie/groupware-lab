import pg from 'pg';
import { privileges } from '../db/internal.ts';
import type { TableClasses } from './tables.ts';

const { escapeIdentifier: id } = pg;

/** public の table の権限を外し、区分のとおりに付け直す。transaction の中で呼ぶ */
export async function applyGrants(
  client: pg.Client,
  appUser: string,
  tables: TableClasses,
): Promise<void> {
  const result = await client.query<{ name: string; kind: string }>(
    `SELECT relname AS name, relkind AS kind FROM pg_class
     WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm', 'f')`,
  );
  const unclassified = result.rows.filter(
    (row) => !tables.has(row.name) || !['r', 'p'].includes(row.kind),
  );
  if (unclassified.length > 0) {
    const names = unclassified.map((row) => row.name).join(', ');
    throw new Error(`区分のない table か view があります: ${names}`);
  }
  const existing = new Set(result.rows.map((row) => row.name));
  const missing = [...tables.keys()].filter((name) => !existing.has(name));
  if (missing.length > 0) {
    throw new Error(`code にある table が DB にありません: ${missing.join(', ')}`);
  }

  const from = `FROM PUBLIC, ${id(appUser)}`;
  await client.query(`REVOKE ALL ON SCHEMA public ${from}`);
  await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public ${from}`);
  await client.query(`REVOKE ALL ON ALL SEQUENCES IN SCHEMA public ${from}`);
  await client.query(`GRANT USAGE ON SCHEMA public TO ${id(appUser)}`);
  for (const [table, tableClass] of tables) {
    await client.query(
      `GRANT ${privileges[tableClass]} ON TABLE public.${id(table)} TO ${id(appUser)}`,
    );
  }
}
