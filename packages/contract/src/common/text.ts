import { z } from 'zod';

/**
 * 任意で、形式の決まった文字の欄(URL など)に使う。
 * 空と空白だけは null にし、ほかは中の schema で検証する。
 */
export function nullIfEmpty<Output>(schema: z.ZodType<Output, string>) {
  return z
    .string()
    .nullable()
    .transform((value) => (value === null || value.trim() === '' ? null : value))
    .pipe(schema.nullable());
}
