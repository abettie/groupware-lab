// API と worker には app の下だけを読ませ、ops の password を読めないようにする
export const opsPasswordName = '/groupware-lab/ops/db-password';

export const controlPasswordName = '/groupware-lab/app/control/db-password';

export function tenantPasswordName(tenantId: string): string {
  return `/groupware-lab/app/tenants/${tenantId}/db-password`;
}
