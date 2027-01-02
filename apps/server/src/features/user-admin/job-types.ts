// job の定義。service と処理(jobs.ts)の両方が参照する
import { defineJob, jobField } from '../../platform/jobs/index.ts';

/** 前の宛先への通知。job に個人情報を入れないように、宛先は監査ログから読む */
export const previousEmailJob = defineJob({
  name: 'user_admin.notify_previous_email',
  data: { auditLogId: jobField.id() },
});
