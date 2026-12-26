import { describe, expect, it } from 'vitest';
import { secretStrings } from './secret.ts';

describe('secretStrings', () => {
  it('指定した文字列を取り出す', () => {
    expect(secretStrings('{"a":{"b":"c"}}', ['b'], 'a').b).toBe('c');
  });

  it.each(['top-secret', '{"password":1}', 'null', '{}'])('%s は値を含まない error', (text) => {
    expect(() => secretStrings(text, ['password'])).toThrow(/^認証情報の応答を解析できません$/);
  });
});
