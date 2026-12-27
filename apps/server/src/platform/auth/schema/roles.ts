// ユーザーのロール。機能の schema.ts から参照できないように、schema/ の中に置く
import { assignableRoles } from '@groupware-lab/contract/common/permission';
import { sql } from 'drizzle-orm';
import { check, foreignKey, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { createdAt, tenantTable } from '../../db/index.ts';
import { users } from '../schema.ts';

export const userRoles = tenantTable.relation(
  'user_roles',
  {
    userId: uuid('user_id').notNull(),
    role: text('role', { enum: assignableRoles }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ name: 'user_roles_user_role_pk', columns: [table.userId, table.role] }),
    foreignKey({
      name: 'user_roles_user_fk',
      columns: [table.userId],
      foreignColumns: [users.id],
    }),
    // contract の assignableRoles と同じ値にする
    check('user_roles_role_ck', sql`${table.role} IN ('announcer', 'tenant_admin')`),
  ],
);
