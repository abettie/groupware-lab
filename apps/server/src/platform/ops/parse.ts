import type { z } from 'zod';

/** command の引数などを検証する。error の message には、入力の値を入れない */
export function parse<T>(schema: z.ZodType<T>, value: unknown, name: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new Error(`${name}の形式が正しくありません`);
  return result.data;
}
