// job の定義。service と処理(jobs.ts)の両方が参照する
import { defineJob, jobField } from '../jobs/index.ts';

/** 本人の申請。API が該当者を調べないように、ログイン ID を渡す */
export const passwordResetJob = defineJob({
  name: 'auth.password_reset',
  data: { loginId: jobField.loginId() },
});

/** 招待と、管理者による送信 */
export const passwordLinkJob = defineJob({
  name: 'auth.password_link',
  data: { userId: jobField.id() },
});

export const passwordChangedJob = defineJob({
  name: 'auth.password_changed',
  data: { userId: jobField.id(), changedAt: jobField.instant() },
});
