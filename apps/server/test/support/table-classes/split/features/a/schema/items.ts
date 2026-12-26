import { idColumn, tenantTable } from '../../../../../../../src/platform/db/index.ts';

export const items = tenantTable.relation('items', { id: idColumn() });
