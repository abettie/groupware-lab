import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) =>
  readFileSync(new URL(`../../infra/envs/local/${name}`, import.meta.url), 'utf8');

describe('local の terraform の安全の設定', () => {
  const providers = read('providers.tf').replace(/ +/g, ' ');

  it.each([
    'https_proxy = "http://127.0.0.1:1"',
    'http_proxy = var.endpoint',
    'access_key = "test"',
    'secret_key = "test"',
    'allowed_account_ids = ["000000000000"]',
    'shared_config_files = ["/dev/null"]',
    'shared_credentials_files = ["/dev/null"]',
  ])('%s', (setting) => {
    expect(providers).toContain(setting);
  });

  it('endpoint は 127.0.0.1 だけを許可する', () => {
    expect(read('variables.tf')).toContain('^http://127\\\\.0\\\\.0\\\\.1:[0-9]+$');
    expect(read('variables.tf')).not.toContain('default');
  });
});
