import { describe, expect, it } from 'vitest';
import { loadConfig } from './index.ts';

describe('loadConfig', () => {
  it('指定がなければ既定値を使う', () => {
    expect(loadConfig({})).toEqual({ host: '127.0.0.1', port: 3000 });
  });

  it('指定した値を使う', () => {
    expect(loadConfig({ HOST: '0.0.0.0', PORT: '8080' })).toEqual({ host: '0.0.0.0', port: 8080 });
  });

  it.each(['1', '65535'])('境界の PORT=%s を受け付ける', (value) => {
    expect(loadConfig({ PORT: value }).port).toBe(Number(value));
  });

  it.each(['', '0', '65536', '-1', '1.5', '1e3', ' 80', 'abc'])('PORT=%j を拒否する', (value) => {
    expect(() => loadConfig({ PORT: value })).toThrow('PORT');
  });

  it('空の HOST を拒否する', () => {
    expect(() => loadConfig({ HOST: '' })).toThrow('HOST');
  });

  it('エラーに値を含めない', () => {
    expect(() => loadConfig({ PORT: 'secret-value' })).toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining('secret-value') as string,
      }),
    );
  });
});
