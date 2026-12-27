import { eq } from 'drizzle-orm';
import { handleControlExternalJob } from '../../platform/jobs/index.ts';
import { tenants } from '../../platform/tenant/control-schema.ts';
import { requestProvisioningJob } from './job-types.ts';

export const tenantControlJobs = [
  handleControlExternalJob(requestProvisioningJob, async (ctx) => {
    const [pending] = await ctx.control
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.status, 'provisioning'))
      .limit(1);
    if (pending) await ctx.events.requestProvisioning(ctx.signal);
  }),
] as const;
