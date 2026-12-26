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

/** fixture を 1 つの repository とみなして調べ、報告された規則名を返す */
async function violatedRules(name: string): Promise<string[]> {
  const cwd = `${fixtures}${name}`;
  const targets = ['apps', 'packages'].filter((dir) => existsSync(`${cwd}/${dir}`));
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [cli, '--config', config, '--output-type', 'json', ...targets],
    { cwd },
  );
  const { summary } = JSON.parse(stdout) as ICruiseResult;
  expect(summary.totalCruised).toBeGreaterThan(0);
  return [...new Set(summary.violations.map((violation) => violation.rule.name))].sort();
}

// 未導入の package は、解決できないことも同時に報告される
const external = ['external-client-only-in-platform', 'no-unresolvable'];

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
  'external-in-platform': ['no-unresolvable'],
  'external-pg': external,
  'external-drizzle': external,
  'external-pg-boss': external,
  'external-aws-sdk': external,
  'external-argon2': external,
  'external-pino': external,
  unresolvable: ['no-unresolvable'],
  'undeclared-package': ['no-undeclared-package'],
  'dev-dependency-in-src': ['no-dev-dependency-in-src'],
};

describe('dependency-cruiser の規則', () => {
  it('すべての fixture に期待値がある', () => {
    expect(readdirSync(fixtures).sort()).toEqual(Object.keys(cases).sort());
  });

  it.concurrent.each(Object.entries(cases))('%s', async (name, expected) => {
    expect(await violatedRules(name)).toEqual(expected);
  });
});
