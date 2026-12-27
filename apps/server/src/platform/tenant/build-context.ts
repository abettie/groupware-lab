// TenantContext の組み立て。接続を用意した側(接続管理、ops)が呼ぶ
import { assertTenantDb, bindTenant } from '../db/internal.ts';
import type { TenantDb } from '../db/index.ts';
import { scopeObjects, type ObjectStore } from '../object-store/index.ts';
import type { PublicContext, TenantContext } from './context.ts';

const unavailable = () => Promise.reject(new Error('この処理では、ファイルを使えません'));

/** ファイルを使わない処理(ops)に渡す */
const noObjectStore: ObjectStore = {
  uploadOrigin: '',
  createUpload: unavailable,
  listParts: unavailable,
  completeUpload: unavailable,
  abortUpload: unavailable,
  head: unavailable,
  deleteObject: unavailable,
  signPart: unavailable,
  signDownload: unavailable,
};

/** db は、tenant の ID で作ったもの。違えば throw する */
export function buildTenantContext(
  base: PublicContext,
  tenant: { id: string; code: string; name: string },
  db: TenantDb,
  objectStore: ObjectStore = noObjectStore,
): TenantContext {
  assertTenantDb(db, tenant.id);
  const tenantRef = Object.freeze({ id: tenant.id, code: tenant.code, name: tenant.name });
  const objects = scopeObjects(objectStore, tenant.id);
  bindTenant(tenantRef, db, objects);
  // base は展開しない。PublicContext に項目を足すときは、ここにも足す
  // TenantContext を作る cast は、ここだけに置く
  // userId は log に自動で付けない。無記名アンケートの回答者が、アプリケーションログから
  // 分からないようにするためである
  return Object.freeze({
    now: base.now,
    request: base.request,
    log: base.log.child({ tenantId: tenant.id }),
    tenant: tenantRef,
    db,
    objects,
  }) as TenantContext;
}
