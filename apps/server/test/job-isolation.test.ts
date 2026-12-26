// すべてのテナントの job について、テナントの分離を確かめる(case は isolation/jobs/{機能}.ts)
import { existsSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { tenantJobs } from '../src/entry/jobs.ts';
import { createTestTenants } from './support/cluster.ts';
import { checkJobIsolation, type JobIsolationCases } from './support/job-isolation.ts';

it('別のテナントのデータを、どの job からも参照、変更できない', { timeout: 600_000 }, async () => {
  const directory = new URL('./isolation/jobs/', import.meta.url);
  const files = existsSync(directory)
    ? readdirSync(directory).filter((file) => file.endsWith('.ts'))
    : [];
  const definitions = await Promise.all(
    files.map(async (file) => {
      const module = (await import(`./isolation/jobs/${file.slice(0, -3)}.ts`)) as {
        default: JobIsolationCases;
      };
      return module.default;
    }),
  );
  let cluster: Awaited<ReturnType<typeof createTestTenants>> | undefined;

  try {
    const failures = await checkJobIsolation(
      { handlers: tenantJobs, definitions },
      async () => (cluster = await createTestTenants(2, { tenant: tenantJobs })),
    );

    expect(failures).toEqual([]);
  } finally {
    await cluster?.close();
  }
});
