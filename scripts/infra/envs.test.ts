import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const infra = new URL('../../infra/', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, infra), 'utf8');
const files = (dir: string) =>
  readdirSync(new URL(`${dir}/`, infra), { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();

const kinds = ['envs', 'bootstrap'];
const environments = ['dev', 'prod'];
const roots = kinds.flatMap((kind) => environments.map((env) => ({ root: `${kind}/${env}`, env })));
// 環境ごとに違ってよい file
const perEnvironment = ['backend.tf', 'settings.tf'];
// state、plan、上書きの file など、commit しない手元の file は比べない
const committed = (name: string) =>
  /(\.tf|\.terraform\.lock\.hcl|\.example)$/.test(name) && !/(^|_)override\.tf$/.test(name);
const common = (dir: string) =>
  files(dir).filter((name) => committed(name) && !perEnvironment.includes(name));

describe.each(kinds)('%s の dev と prod', (kind) => {
  it('backend.tf と settings.tf のほかは同じ', () => {
    const names = common(`${kind}/dev`);
    expect(names).toContain('providers.tf');
    expect(common(`${kind}/prod`)).toEqual(names);
    for (const name of names) {
      expect(read(`${kind}/prod/${name}`), name).toBe(read(`${kind}/dev/${name}`));
    }
  });
});

describe.each(roots)('$root の安全の設定', ({ root, env }) => {
  const tf = files(root)
    .filter((name) => name.endsWith('.tf') && committed(name))
    .map((name) => read(`${root}/${name}`))
    .join('\n');

  it('すべての provider "aws" がアカウントを制限する', () => {
    const blocks = tf.match(/^provider "aws" \{\n[\s\S]*?^\}/gm) ?? [];
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks).toHaveLength(tf.match(/provider\s+"?aws"?\s*\{/g)?.length ?? 0);
    for (const block of blocks) {
      expect(block).toMatch(/^ {2}allowed_account_ids += \[var\.account_id\]$/m);
    }
  });

  it('provider "aws" と、test の mock_provider "aws" の alias が一致する', () => {
    const aliases = (blocks: string[]) =>
      blocks.map((block) => /^ {2}alias\s*=\s*"([^"]+)"/m.exec(block)?.[1] ?? '').sort();
    const providers = aliases(tf.match(/^provider "aws" \{\n[\s\S]*?^\}/gm) ?? []);
    const tests = files(`${root}/tests`).filter((name) => name.endsWith('.tftest.hcl'));
    expect(tests.length).toBeGreaterThan(0);
    for (const name of tests) {
      const mocks =
        read(`${root}/tests/${name}`).match(/^mock_provider "aws" \{(?:\}|\n[\s\S]*?^\})/gm) ?? [];
      expect(aliases(mocks), name).toEqual(providers);
    }
  });

  it('module と resource は、アカウントの印の後に作る', () => {
    const marker = root.startsWith('envs/') ? 'data.aws_ssm_parameter.environment' : 'module.state';
    const blocks = tf.match(/^(?:module|resource) [^\n]*\{\n[\s\S]*?^\}/gm) ?? [];
    expect(blocks).toHaveLength(tf.match(/^\s*(?:module|resource)\s+"/gm)?.length ?? 0);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      // bootstrap の module "state" は、印を作る側
      if (marker === 'module.state' && block.startsWith('module "state" ')) continue;
      expect(block).toContain(`\n  depends_on = [${marker}]\n`);
    }
  });

  it('backend の key は環境名で始まり、bucket を直書きしない', () => {
    const backend = read(`${root}/backend.tf`);
    expect(backend).toMatch(new RegExp(`^ +key += "${env}/`, 'm'));
    expect(backend).not.toMatch(/^\s*bucket\s*=/m);
  });

  it('account_id に default がなく、アカウント ID を直書きしない', () => {
    const variable = /^variable "account_id" \{\n[\s\S]*?^\}/m.exec(tf)?.[0];
    expect(variable).toBeDefined();
    expect(variable).not.toMatch(/^\s*default\s*=/m);
    expect(tf).not.toMatch(/(?<!\d)\d{12}(?!\d)/);
  });
});
