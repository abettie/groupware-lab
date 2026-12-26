import { z } from 'zod';

const port = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535));

const EnvSchema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: port.default(3000),
});

export interface Config {
  host: string;
  port: number;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    // 値には秘密情報が入りうるため、変数名だけを出す
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`環境変数の値が正しくありません: ${names.join(', ')}`);
  }
  return { host: result.data.HOST, port: result.data.PORT };
}

export function loadConfigFromProcess(): Config {
  return loadConfig(process.env);
}
