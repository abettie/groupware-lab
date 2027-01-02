import { userActions } from '@groupware-lab/contract/audit/user';
import { z } from 'zod';
import { findAuditDetail } from '../../platform/audit/index.ts';
import { handleMailJob } from '../../platform/jobs/index.ts';
import { mail } from '../../platform/mail/index.ts';
import { previousEmailJob } from './job-types.ts';
import { emailChangedMail } from './mails.ts';

const EmailChanged = z.strictObject(userActions['user.email_changed'].fields);

export const userAdminJobs = [
  // 乗っ取りに気づけるように、対象の人が無効になっていても送る
  handleMailJob(previousEmailJob, async (_, tx, { auditLogId }) => {
    const detail = await findAuditDetail(tx, auditLogId, 'user.email_changed');
    if (detail === undefined) return null;
    const { before } = EmailChanged.parse(detail).email;
    return before === null ? null : mail(emailChangedMail, before, {});
  }),
] as const;
