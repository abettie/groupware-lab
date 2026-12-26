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
