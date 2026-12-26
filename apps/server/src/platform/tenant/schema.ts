import { bigint, uuid } from 'drizzle-orm/pg-core';
import { createdAt, tenantTable } from '../db/index.ts';

/** この DB がどのテナントのものかを示す 1 行。新しい接続ごとに照合する */
export const tenantInfo = tenantTable.readOnly('tenant_info', {
  tenantId: uuid('tenant_id').primaryKey(),
  /** ops が検査に通した migration の日時。null は利用できない */
  schemaVersion: bigint('schema_version', { mode: 'number' }),
  createdAt: createdAt(),
});
