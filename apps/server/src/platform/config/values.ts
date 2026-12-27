// 複数の設定で使う、環境変数の値の形
import { z } from 'zod';

export const integer = (min: number, max: number) =>
  z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(min).max(max));

/** path などを含まない、ブラウザーが Origin に入れる形 */
export const origin = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return ['http:', 'https:'].includes(url.protocol) && url.origin === value;
});

// DB の user の接続の上限(40)を超えない
export const poolMax = integer(1, 40);

export const bucketName = z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/);
