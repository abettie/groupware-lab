// すべての API について、テナントの分離を確かめる(case は isolation/{機能}.ts)
import { readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { tenantJobs } from '../src/entry/jobs.ts';
import { apiRoutes } from '../src/entry/routes.ts';
import exempt from './isolation/exempt.ts';
import { createTestTenants } from './support/cluster.ts';
import { checkIsolation, type IsolationCases } from './support/isolation.ts';

it('別のテナントのデータを、どの API からも参照、変更できない', { timeout: 600_000 }, async () => {
  const files = readdirSync(new URL('./isolation/', import.meta.url)).filter(
    (file) => file.endsWith('.ts') && file !== 'exempt.ts',
  );
  const definitions = await Promise.all(
    files.map(async (file) => {
      const module = (await import(`./isolation/${file.slice(0, -3)}.ts`)) as {
        default: IsolationCases;
      };
      return module.default;
    }),
  );
  let cluster: Awaited<ReturnType<typeof createTestTenants>> | undefined;

  try {
    const failures = await checkIsolation(
      { routes: apiRoutes, definitions, exempt },
      // API が登録する job の queue も作る
      async () => (cluster = await createTestTenants(2, { tenant: tenantJobs })),
    );

    expect(failures).toEqual([]);
  } finally {
    await cluster?.close();
  }
});
