import { describe, expect, it, vi } from 'vitest';
import { toFieldErrorCode } from './common/field-error.ts';
import { NewPassword } from './password.ts';

const codes = (value: string) =>
  NewPassword.safeParse(value, { reportInput: true }).error?.issues.map(toFieldErrorCode);

describe('NewPassword', () => {
  it.each([15, 128])('%d 文字は使える', (length) => {
    expect(codes('a'.repeat(length))).toBeUndefined();
  });

  it('14 文字は短く、129 文字は長い', () => {
    expect(codes('a'.repeat(14))).toEqual(['too_short']);
    expect(codes('a'.repeat(129))).toEqual(['too_long']);
    expect(codes('')).toEqual(['required']);
  });

  it('絵文字は 1 文字と数える', () => {
    expect(codes('😀'.repeat(14))).toEqual(['too_short']);
    expect(codes('😀'.repeat(15))).toBeUndefined();
    expect(codes('😀'.repeat(128))).toBeUndefined();
    expect(codes('😀'.repeat(129))).toContain('too_long');
  });

  it('NFC にそろえてから数え、空白は除かない', () => {
    // 分解した「が」は 2 つの code point
    const decomposed = 'か\u3099'.repeat(8);
    expect(codes(decomposed)).toEqual(['too_short']);
    expect(NewPassword.parse(' '.repeat(15))).toBe(' '.repeat(15));
    expect(NewPassword.parse('か\u3099'.repeat(15))).toBe('が'.repeat(15));
  });

  it('正規化の後が 128 文字なら、分解した形でも使える', () => {
    expect(NewPassword.parse('😀'.repeat(128))).toBe('😀'.repeat(128));
    // 1 文字が 4 文字(code point)に分解される
    expect(NewPassword.parse('\u1F82'.normalize('NFD').repeat(128))).toBe('\u1F82'.repeat(128));
    expect(NewPassword.parse('か\u3099'.repeat(128))).toBe('が'.repeat(128));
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
