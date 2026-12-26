import { sql } from 'drizzle-orm';
import { check, jsonb, text, unique } from 'drizzle-orm/pg-core';
import { controlTable } from '../db/control.ts';
import { createdAt, randomIdColumn, updatedAt, version } from '../db/index.ts';

export const tenants = controlTable.entity(
  'tenants',
  {
    id: randomIdColumn(),
    code: text('code').notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: ['provisioning', 'active', 'suspended'] })
      .notNull()
      .default('provisioning'),
    initialAdmin: jsonb('initial_admin'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    version: version(),
  },
  (table) => [
    unique('tenants_code_uq').on(table.code),
    check('tenants_code_ck', sql`${table.code} ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'`),
    check('tenants_name_ck', sql`char_length(${table.name}) BETWEEN 1 AND 100`),
    check('tenants_status_ck', sql`${table.status} IN ('provisioning', 'active', 'suspended')`),
  ],
);
