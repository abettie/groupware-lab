/** 環境に 1 つずつ作る user と DB の名前。テストは別名を使い、開発用と混ざらないようにする */
export interface ClusterNames {
  opsUser: string;
  controlDatabase: string;
  controlAppUser: string;
}

export const defaultClusterNames: ClusterNames = {
  opsUser: 'groupware_ops',
  controlDatabase: 'groupware_control',
  controlAppUser: 'groupware_control_app',
};

const TENANT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isTenantId(value: unknown): value is string {
  return typeof value === 'string' && TENANT_ID.test(value);
}

/** DB 名と user 名は、内部で作った ID だけから決める */
export function tenantDatabaseName(tenantId: string): string {
  if (!isTenantId(tenantId)) throw new Error('tenant ID の形式が正しくありません');
  return `tenant_${tenantId.replaceAll('-', '')}`;
}

export function tenantAppUser(tenantId: string): string {
  return `${tenantDatabaseName(tenantId)}_app`;
}
