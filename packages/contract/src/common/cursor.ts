import { z } from 'zod';

/** 一覧の続きを指す値。画面は中身を解釈しない */
export const Cursor = z
  .string()
  .max(500)
  .regex(/^[A-Za-z0-9_-]+$/);

/** 増え続ける一覧の 1 回の件数。query は文字列なので、数に変える */
export const PageLimit = z.coerce.number().int().min(1).max(100).default(50);
