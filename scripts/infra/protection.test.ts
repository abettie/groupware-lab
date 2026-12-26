import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) =>
  readFileSync(new URL(`../../infra/${path}`, import.meta.url), 'utf8');
// 先頭の行が header の、最上位の block
const block = (path: string, header: string) =>
  new RegExp(`^${header.replaceAll(' ', ' +')} *\\{\\n[\\s\\S]*?^\\}`, 'm').exec(read(path))?.[0] ??
  '';
// 行全体が「名前 = 値」(comment にした行は一致しない)
const setting = (name: string, value: string) => {
  const escaped = value.replace(/[.?[\]()]/g, '\\$&').replaceAll(' ', '\\s*');
  return new RegExp(`^\\s*${name}\\s*=\\s*${escaped}\\s*$`, 'm');
};

// 削除の保護と、DB を置く場所が、後の変更で弱くならないことを確かめる
describe('削除の保護', () => {
  it.each([
    ['database', 'aws_db_instance.this.id'],
    ['storage', 'aws_s3_bucket.this.id'],
  ])('%s は、消す plan を止める', (module, trigger) => {
    const protection = block(`modules/${module}/main.tf`, 'resource "terraform_data" "protection"');
    expect(protection).toMatch(setting('count', 'var.deletion_protection ? 1 : 0'));
    expect(protection).toMatch(setting('triggers_replace', trigger));
    expect(protection).toMatch(setting('prevent_destroy', 'true'));
  });
});

describe.each(['dev', 'prod'])('envs/%s の DB とファイル', (env) => {
  const main = `envs/${env}/main.tf`;

  it('DB は private subnet と DB の security group に置く', () => {
    const database = block(main, 'module "database"');
    expect(database).toMatch(setting('subnet_ids', 'module.network.private_subnet_ids'));
    expect(database).toMatch(
      setting('vpc_security_group_ids', '[module.network.security_group_ids.db]'),
    );
  });

  it('bucket は TLS の強制を外さない', () => {
    const storage = block(main, 'module "storage"');
    expect(storage).toContain('source');
    expect(storage).not.toContain('require_tls');
  });
});
