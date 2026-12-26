import { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import type { Env } from './env.ts';

const HEADER = '# 自動生成(npm run local -- up)。直接編集しない。\n';

function quote(value: string): string {
  if (/^[\w./:=@-]*$/.test(value)) return value;
  const mark = ["'", '"', '`'].find((candidate) => !value.includes(candidate));
  if (mark === undefined || value.includes('\n')) {
    throw new Error('env file に書けない値があります');
  }
  return `${mark}${value}${mark}`;
}

export function formatEnv(values: Env): string {
  const lines = Object.entries(values).map(([name, value]) => `${name}=${quote(value)}\n`);
  return HEADER + lines.join('');
}

export function writeEnvFile(file: string, values: Env): void {
  const temporary = `${file}.tmp`;
  rmSync(temporary, { force: true });
  writeFileSync(temporary, formatEnv(values), { mode: 0o600, flag: 'wx' });
  chmodSync(temporary, 0o600);
  renameSync(temporary, file);
}

export function readEnvFile(file: string): Env {
  return parseEnv(readFileSync(file, 'utf8')) as Env;
}
