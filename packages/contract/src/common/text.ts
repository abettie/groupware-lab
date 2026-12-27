import { z } from 'zod';

/** 制御文字、改行、単独の surrogate、表示の向きを変える文字を含まない 1 行 */
export const plainLine = /^[^\p{Cc}\p{Cs}\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069]*$/u;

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

/** 画面で link にする URL。javascript: などは拒む */
export const HttpUrl = z
  .string()
  .trim()
  // URL の解析の前に、長さの上限を先に確かめる
  .max(2000, { abort: true })
  .check(z.url({ protocol: /^https?$/ }))
  // `http:example.com` は、ブラウザーが相対の path として読む
  .regex(/^https?:\/\//i);

/** 名前などの 1 行。前後の空白を除き、NFC にそろえて 1〜max 文字にする */
export function requiredLine(max: number) {
  return (
    z
      .string()
      // NFC の 1 文字は、分解した形で最大 4 文字になる
      .max(max * 4, { abort: true })
      .trim()
      .normalize('NFC')
      .min(1)
      .max(max)
      .regex(plainLine)
  );
}
