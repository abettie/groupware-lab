import { z } from 'zod';
import { parseEnv, type Env } from './parse-env.ts';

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

export function loadConfig(env: Env): Config {
  const { HOST, PORT, API_TLS, WEB_DIST_DIR } = parseEnv(EnvSchema, env);
  return {
    host: HOST,
    port: PORT,
    tls: API_TLS === 'on',
    ...(WEB_DIST_DIR !== undefined && { webDistDir: WEB_DIST_DIR }),
  };
}
