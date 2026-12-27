// job の定義。service と処理(jobs.ts)の両方が参照する
import { defineControlJob } from '../../platform/jobs/index.ts';

/** 登録の直後と、作成待ちが残っている間の定期実行で、ops の起動を依頼する */
export const requestProvisioningJob = defineControlJob({
  name: 'tenant.request_provisioning',
  data: {},
  schedule: '*/10 * * * *',
});
