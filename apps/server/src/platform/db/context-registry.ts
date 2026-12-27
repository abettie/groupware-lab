// TenantContext と SystemContext の値の組を覚えて、差し替えを見つける。登録するのは platform/tenant だけ。
// assertSameTenant からも使い、db は tenant を参照できないので、ここに置く
const tenantParts = new WeakMap<object, { db: object; objects: object }>();
const userTenants = new WeakMap<object, object>();
const adminControls = new WeakMap<object, object>();

/** buildTenantContext が作った tenant、db、objects の組 */
export function bindTenant(tenant: object, db: object, objects: object): void {
  tenantParts.set(tenant, { db, objects });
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

/** ctx の tenant、db、objects、user が、作ったときの組でなければ throw */
export function assertContext(ctx: object): void {
  const { tenant, db, objects, user } = ctx as {
    tenant?: object;
    db?: object;
    objects?: object;
    user?: object;
  };
  const parts = tenant === undefined ? undefined : tenantParts.get(tenant);
  const bound =
    parts !== undefined &&
    parts.db === db &&
    parts.objects === objects &&
    (!('user' in ctx) || (user !== undefined && userTenants.get(user) === tenant));
  if (!bound) throw new Error('context の tenant、db、objects、user の組が一致しません');
}
