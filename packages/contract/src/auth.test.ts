import { describe, expect, it, vi } from 'vitest';
import { toFieldErrorCode } from './common/field-error.ts';
import { PasswordInput } from './auth.ts';

const codes = (value: string) =>
  PasswordInput.safeParse(value, { reportInput: true }).error?.issues.map(toFieldErrorCode);

describe('PasswordInput', () => {
  it.each([1, 256])('%d 文字は使える', (length) => {
    expect(codes('a'.repeat(length))).toBeUndefined();
  });

  it('257 文字は長い', () => {
    expect(codes('a'.repeat(257))).toEqual(['too_long']);
  });

  it('絵文字は 1 文字と数える', () => {
    expect(codes('😀'.repeat(256))).toBeUndefined();
    expect(codes('😀'.repeat(257))).toEqual(['too_long']);
  });

  it('正規化の後が 256 文字なら、分解した形でも使える', () => {
    // 1 文字が 4 文字(code point)に分解されるので、ちょうど 1024 文字
    const decomposed = '\u1F82'.normalize('NFD').repeat(256);
    expect(decomposed).toHaveLength(1024);
    expect(PasswordInput.parse(decomposed)).toBe('\u1F82'.repeat(256));
  });

  it.each([1025, 1_000_000])('%d 文字(code point)は、長さの検査だけで拒否する', (length) => {
    const normalize = vi.spyOn(String.prototype, 'normalize');
    try {
      expect(codes('a'.repeat(length))).toEqual(['too_long']);
      expect(normalize).not.toHaveBeenCalled();
    } finally {
      normalize.mockRestore();
    }
  });
});
