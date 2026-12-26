import type { z } from 'zod';

export type Env = Record<string, string | undefined>;

export function parseEnv<S extends z.ZodType>(schema: S, env: Env): z.output<S> {
  const result = schema.safeParse(env);
  if (!result.success) {
    // 値には秘密情報が入りうるため、変数名だけを出す
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`環境変数の値が正しくありません: ${names.join(', ')}`);
  }
  return result.data;
}
