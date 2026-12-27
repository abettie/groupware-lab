// 監査ログの操作の一覧(docs/design/auth-and-permissions.md 7 章)
import { mergeAuditActions } from '../common/audit.ts';
import { authActions } from './auth.ts';
import { opsActions } from './ops.ts';
import { systemAdminActions } from './system-admin.ts';
import { systemAuthActions } from './system-auth.ts';
import { tenantActions } from './tenant.ts';
import { userActions } from './user.ts';

/** テナント DB の監査ログ */
export const tenantAuditActions = mergeAuditActions(
  // 1 機能 1 行を、名前の順に足す
  authActions,
  userActions,
);

/** 共通 DB の監査ログ */
export const controlAuditActions = mergeAuditActions(
  // 1 機能 1 行を、名前の順に足す
  opsActions,
  systemAdminActions,
  systemAuthActions,
  tenantActions,
);

export type AuditActionName = keyof typeof tenantAuditActions | keyof typeof controlAuditActions;
