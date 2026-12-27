import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { ICruiseResult } from 'dependency-cruiser';
import { describe, expect, it } from 'vitest';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const config = fileURLToPath(new URL('./dependency-cruiser.js', import.meta.url));
const cli = fileURLToPath(
  new URL('../../node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', import.meta.url),
);

/** fixture を 1 つの repository とみなして調べる */
async function cruise(name: string): Promise<ICruiseResult['summary']> {
  const cwd = `${fixtures}${name}`;
  const targets = ['apps', 'packages'].filter((dir) => existsSync(`${cwd}/${dir}`));
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [cli, '--config', config, '--output-type', 'json', ...targets],
    { cwd },
  );
  const { summary } = JSON.parse(stdout) as ICruiseResult;
  expect(summary.totalCruised).toBeGreaterThan(0);
  return summary;
}

/** 報告された規則名を返す */
async function violatedRules(name: string): Promise<string[]> {
  const { violations } = await cruise(name);
  return [...new Set(violations.map((violation) => violation.rule.name))].sort();
}

// 外部の client は、install の有無で同時に報告される規則が変わるため、この規則の有無だけを見る
const externalRule = 'external-client-only-in-platform';
const externalFiles = [
  'pg',
  'drizzle',
  'postgres-js',
  'pg-proxy',
  'pg-boss',
  'aws-sdk',
  'argon2',
  'pino',
];

const cases: Record<string, string[]> = {
  ok: [],
  'platform-to-features': ['platform-is-lowest'],
  'platform-to-control': ['platform-is-lowest'],
  'platform-to-entry': ['entry-is-top', 'platform-is-lowest'],
  'features-to-control': ['features-control-separate'],
  'control-to-features': ['features-control-separate'],
  'features-to-entry': ['entry-is-top'],
  'server-to-web': ['no-web-from-server'],
  'contract-to-web': ['contract-is-independent', 'no-web-from-server'],
  'contract-to-server': ['contract-is-independent'],
  'web-to-server-value': ['web-server-types-only'],
  'web-shared-to-features': ['web-shared-no-features'],
  'feature-internal': ['feature-public-only'],
  'web-feature-internal': ['feature-public-only'],
  'feature-upward': ['feature-direction'],
  'feature-unlisted': ['feature-direction'],
  'feature-base-to-business': ['feature-direction'],
  'feature-to-portal': ['feature-direction'],
  'web-feature-upward': ['feature-direction'],
  'web-feature-unlisted': ['feature-direction'],
  'schema-to-internal': ['feature-public-only'],
  'internal-to-schema': ['feature-public-only'],
  'schema-upward-to-index': ['feature-direction'],
  'index-to-own-schema': ['index-no-own-schema'],
  circular: ['no-circular'],
  'circular-type-only': ['no-circular'],
  'circular-base-features': ['no-circular'],
  'circular-through-schema': ['no-circular'],
  unresolvable: ['no-unresolvable'],
  'undeclared-package': ['no-undeclared-package'],
  'dev-dependency-in-src': ['no-dev-dependency-in-src'],
  'server-src-outside-layout-from': ['outside-layout'],
  'server-src-outside-layout-to': ['outside-layout'],
  'server-features-file': ['outside-layout'],
  'web-src-outside-layout-from': ['outside-layout'],
  'web-src-outside-layout-to': ['outside-layout'],
  'web-features-file': ['outside-layout'],
  'server-src-to-outside-src': ['src-imports-only-src'],
  'server-src-via-scripts': ['src-imports-only-src'],
  'contract-src-to-outside-src': ['src-imports-only-src'],
  'config-value-outside-entry': ['config-only-from-entry'],
  'web-node-module': ['web-no-node-modules'],
  'web-test-support-from-src': ['test-support-only-from-tests'],
  'web-gallery-from-app': ['gallery-is-isolated'],
  'platform-allowed': [],
  'logger-from-context': ['logger-from-context'],
  'after-commit-from-feature': ['after-commit-platform-only'],
  'raw-sql-from-audit': ['raw-sql-jobs-only'],
  'raw-sql-from-jobs': [],
  'platform-part-internal': ['platform-public-only'],
  'platform-part-internal-from-platform': ['platform-public-only'],
  'platform-root-to-internal': ['platform-public-only'],
  'schema-to-platform-schema': [],
  'schema-to-platform-schema-directory': ['platform-public-only'],
  'platform-schema-from-service': ['platform-public-only'],
  'schema-to-platform-internal': ['platform-public-only'],
  'platform-db-internal': ['platform-public-only'],
  'control-db-from-feature': ['control-db-restricted'],
  'control-schema-from-entry': ['control-db-restricted'],
  'tenant-value-from-feature': ['tenant-connection-restricted'],
  'ops-from-api': ['ops-only-from-entry'],
  'auth-ops-from-api': ['auth-ops-restricted'],
  'secrets-from-feature': ['secrets-restricted'],
  'object-store-from-feature': ['object-store-restricted'],
  'events-from-feature': ['events-restricted'],
  'entry-to-internal': ['entry-imports'],
};

describe('dependency-cruiser の規則', () => {
  it('すべての fixture に期待値がある', () => {
    const names = [...Object.keys(cases), 'external', 'external-allowed'];
    expect(readdirSync(fixtures).sort()).toEqual(names.sort());
  });

  it('platform の外で外部の client を使うと、file ごとに報告する', async () => {
    const { violations } = await cruise('external');
    const reported = violations.filter((v) => v.rule.name === externalRule).map((v) => v.from);

    expect(reported.sort()).toEqual(
      externalFiles.map((file) => `apps/server/src/features/schedule/${file}.ts`).sort(),
    );
  });

  it('platform と DB を使うテストは、外部の client を使える', async () => {
    expect(await violatedRules('external-allowed')).not.toContain(externalRule);
  });

  it.concurrent.each(Object.entries(cases))('%s', async (name, expected) => {
    expect(await violatedRules(name)).toEqual(expected);
  });
});
