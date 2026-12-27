import { eq } from 'drizzle-orm';
import { handleControlMailJob } from '../../jobs/index.ts';
import { mail } from '../../mail/index.ts';
import { systemPasswordChangedMail } from '../mails.ts';
import { systemAdmins } from './control-schema.ts';
import { systemPasswordChangedJob, systemPasswordLinkJob } from './job-types.ts';
import { issueSystemPasswordLink } from './password-links.ts';

export const systemAuthControlJobs = [
  handleControlMailJob(systemPasswordLinkJob, (ctx, tx, { systemAdminId }) =>
    issueSystemPasswordLink(ctx, tx, systemAdminId),
  ),
  handleControlMailJob(systemPasswordChangedJob, async (_, tx, { systemAdminId, changedAt }) => {
    const [admin] = await tx
      .select({ email: systemAdmins.email, disabledAt: systemAdmins.disabledAt })
      .from(systemAdmins)
      .where(eq(systemAdmins.id, systemAdminId));
    if (!admin || admin.disabledAt !== null) return null;
    return mail(systemPasswordChangedMail, admin.email, { changedAt: new Date(changedAt) });
  }),
] as const;
