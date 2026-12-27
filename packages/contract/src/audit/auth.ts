import { auditField, defineAuditActions } from '../common/audit.ts';

export const loginFailureReasons = ['invalid_credentials', 'user_disabled'] as const;

/** 初回の設定と、再設定 */
export const passwordPurposes = ['initial', 'reset'] as const;

export const authActions = defineAuditActions({
  'auth.login_succeeded': { label: 'ログイン', target: 'user', fields: {} },
  'auth.login_failed': {
    label: 'ログインの失敗',
    target: 'user',
    targetOptional: true,
    fields: { reason: auditField.oneOf(loginFailureReasons) },
  },
  // 制限中の試行は記録しないので、始まりだけを残す
  'auth.login_blocked': {
    label: 'ログインの制限の開始',
    target: 'user',
    targetOptional: true,
    fields: { seconds: auditField.count() },
  },
  'auth.logged_out': { label: 'ログアウト', target: 'user', fields: {} },
  // 申請の API は該当者を調べないので、対象がない
  'auth.password_reset_requested': {
    label: 'パスワードの再設定の申請',
    target: 'user',
    targetOptional: true,
    fields: {},
  },
  'auth.password_link_requested': {
    label: 'パスワードの設定用のメールの送信の依頼',
    target: 'user',
    fields: {},
  },
  'auth.password_link_issued': {
    label: 'パスワードの設定用のメールの送信',
    target: 'user',
    fields: { purpose: auditField.oneOf(passwordPurposes) },
  },
  'auth.password_set': {
    label: 'パスワードの設定',
    target: 'user',
    fields: { purpose: auditField.oneOf(passwordPurposes) },
  },
  'auth.password_changed': { label: 'パスワードの変更', target: 'user', fields: {} },
  'auth.password_change_failed': { label: 'パスワードの変更の失敗', target: 'user', fields: {} },
});
