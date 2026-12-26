// TenantContext と SystemContext の値の組を覚えて、差し替えを見つける。登録するのは platform/tenant だけ。
// assertSameTenant からも使い、db は tenant を参照できないので、ここに置く
const tenantDbs = new WeakMap<object, object>();
const userTenants = new WeakMap<object, object>();
const adminControls = new WeakMap<object, object>();

/** open が作った tenant と db の組 */
export function bindTenant(tenant: object, db: object): void {
  tenantDbs.set(tenant, db);
}

/** withUser が作った user と tenant の組 */
export function bindUser(user: object, tenant: object): void {
  userTenants.set(user, tenant);
}

/** withSystemAdmin が作った systemAdmin と control の組 */
export function bindSystemAdmin(systemAdmin: object, control: object): void {
  adminControls.set(systemAdmin, control);
}

/** ctx の systemAdmin と control が、作ったときの組でなければ throw */
export function assertSystemContext(ctx: object): void {
  const { systemAdmin, control } = ctx as { systemAdmin?: object; control?: object };
  const bound =
    systemAdmin !== undefined &&
    control !== undefined &&
    adminControls.get(systemAdmin) === control;
  if (!bound) throw new Error('context の systemAdmin と control の組が一致しません');
}

/** ctx の tenant、db、user が、作ったときの組でなければ throw */
export function assertContext(ctx: object): void {
  const { tenant, db, user } = ctx as { tenant?: object; db?: object; user?: object };
  const bound =
    tenant !== undefined &&
    db !== undefined &&
    tenantDbs.get(tenant) === db &&
    (!('user' in ctx) || (user !== undefined && userTenants.get(user) === tenant));
  if (!bound) throw new Error('context の tenant、db、user の組が一致しません');
}
