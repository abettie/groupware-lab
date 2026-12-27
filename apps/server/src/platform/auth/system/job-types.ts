// システム管理者の job。共通 DB に置く
import { defineControlJob, jobField } from '../../jobs/index.ts';

export const systemPasswordLinkJob = defineControlJob({
  name: 'system_auth.password_link',
  data: { systemAdminId: jobField.id() },
});

export const systemPasswordChangedJob = defineControlJob({
  name: 'system_auth.password_changed',
  data: { systemAdminId: jobField.id(), changedAt: jobField.instant() },
});
