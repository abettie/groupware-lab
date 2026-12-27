// 一覧の cursor(api-conventions.md 6 章)。並びに使う値を base64url の JSON にする
import type { z } from 'zod';
import { InvalidInputError } from './error.ts';

const MAX_LENGTH = 500;

export const encodeCursor = (value: unknown): string =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

/** 改変できる値なので、schema で検証する。合わなければ 400。認可の条件は別に毎回付ける */
export function decodeCursor<T>(schema: z.ZodType<T>, cursor: string): T {
  if (cursor.length <= MAX_LENGTH) {
    try {
      const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
      const result = schema.safeParse(value);
      if (result.success) return result.data;
    } catch {
      // JSON でない値も、下の 400 にする
    }
  }
  throw new InvalidInputError([{ path: 'cursor', code: 'invalid' }]);
}
