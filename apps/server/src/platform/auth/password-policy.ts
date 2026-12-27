// 推測されやすいパスワードの拒否。一覧は repository に置き、外部に問い合わせない
import { readFileSync } from 'node:fs';
import { AppError } from '../http/index.ts';

export interface PasswordPolicy {
  /** 一覧、ログイン ID、テナントコードのどれかと同じなら password_not_allowed */
  assertAllowed(password: string, account: { tenantCode?: string; loginId?: string }): void;
}

/** 起動時に 1 回だけ読む */
const commonPasswords: ReadonlySet<string> = new Set(
  readFileSync(new URL('./common-passwords.txt', import.meta.url), 'utf8')
    .split(/\r?\n/)
    .filter((line) => line !== '' && !line.startsWith('#')),
);

export function createPasswordPolicy(): PasswordPolicy {
  return {
    assertAllowed(password, { tenantCode, loginId }) {
      const lower = password.toLowerCase();
      if (commonPasswords.has(lower) || lower === tenantCode || lower === loginId) {
        throw new AppError('password_not_allowed');
      }
    },
  };
}
