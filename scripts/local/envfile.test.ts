import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatEnv, readEnvFile, writeEnvFile } from './envfile.ts';

describe('env file', () => {
  it('記号を含む値を、そのまま読み戻せる', () => {
    const directory = mkdtempSync(join(tmpdir(), 'gwlab-env-'));
    try {
      const file = join(directory, '.env.local');
      const values = { A: 'plain', B: 'a #b $c "d"', C: "e'f", D: '/path with space/ca.pem' };
      writeFileSync(file, 'old', { mode: 0o644 });
      writeEnvFile(file, values);
      expect(readEnvFile(file)).toEqual(values);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('自動生成の comment を付ける', () => {
    expect(formatEnv({ A: '1' })).toMatch(/^# 自動生成.*\nA=1\n$/);
  });

  it('改行を含む値は書かない', () => {
    expect(() => formatEnv({ A: 'a\nB=1' })).toThrow();
  });
});
