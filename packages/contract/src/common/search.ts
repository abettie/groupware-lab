import { z } from 'zod';
import { plainLine } from './text.ts';

/** 一覧の検索語(api-conventions.md 3 章)。空は指定なしと同じで、undefined にする */
export const SearchText = z
  .string()
  // NFC の 1 文字は、分解した形で最大 4 文字になる
  .max(400, { abort: true })
  .trim()
  .normalize('NFC')
  .max(100)
  .regex(plainLine)
  .transform((value) => (value === '' ? undefined : value));
