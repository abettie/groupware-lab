import { z } from 'zod';

const port = z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535));

const EnvSchema = z.object({
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: port.default(3000),
  API_TLS: z.enum(['on', 'off']).default('on'),
  WEB_DIST_DIR: z.string().min(1).optional(),
});

export interface Config {
  host: string;
  port: number;
  tls: boolean;
  /** 画面の build 結果の directory。なければ画面を配信しない */
  webDistDir?: string;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    // 値には秘密情報が入りうるため、変数名だけを出す
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`環境変数の値が正しくありません: ${names.join(', ')}`);
  }
  const { HOST, PORT, API_TLS, WEB_DIST_DIR } = result.data;
  return {
    host: HOST,
    port: PORT,
    tls: API_TLS === 'on',
    ...(WEB_DIST_DIR !== undefined && { webDistDir: WEB_DIST_DIR }),
  };
}

export function loadConfigFromProcess(): Config {
  return loadConfig(process.env);
}

export {
  loadOpsConfig,
  loadOpsConfigFromProcess,
  type DbServer,
  type OpsConfig,
} from './ops-config.ts';
