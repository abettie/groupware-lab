import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createPasswordPolicy } from './password-policy.ts';

const policy = createPasswordPolicy();
const account = { tenantCode: 'alpha-company-tenant', loginId: 'taro.yamada.0001' };
const allowed = (password: string) => () => {
  policy.assertAllowed(password, account);
};

describe('PasswordPolicy', () => {
  it.each(['123456789012345', 'QWERTYUIOPASDFGHJKL', 'Alpha-Company-Tenant', 'TARO.yamada.0001'])(
    '%s は拒否する',
    (password) => {
      expect(allowed(password)).toThrow('password_not_allowed');
    },
  );

  it('一覧になく、ID とコードのどちらでもない値は使える', () => {
    expect(allowed('correct horse battery staple 2026')).not.toThrow();
    // 説明の行は、拒否する値にしない
    expect(
      allowed('# よく使われるパスワード(15 文字以上、小文字)。先頭が # の行は説明'),
    ).not.toThrow();
  });
});

describe('common-passwords.txt', () => {
  const list = readFileSync(new URL('./common-passwords.txt', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line !== '' && !line.startsWith('#'));

  // ASVS 6.2.4
  it('3,000 件以上ある', () => {
    expect(list.length).toBeGreaterThanOrEqual(3000);
  });

  it('すべて 15 文字以上の小文字で、重複がない', () => {
    expect(list.filter((line) => Array.from(line).length < 15)).toEqual([]);
    expect(list.filter((line) => line !== line.toLowerCase())).toEqual([]);
    expect(new Set(list).size).toBe(list.length);
  });
});
