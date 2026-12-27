import { z } from 'zod';
import { loadConnectionConfig, readTextFile, type ConnectionConfig } from './connection-config.ts';
import { parseEnv, type Env } from './parse-env.ts';
import { loadConfig, type Config } from './server-config.ts';
import { bucketName, integer, origin, poolMax } from './values.ts';

export interface ApiConfig extends Config, ConnectionConfig {
  /** 画面の origin。CSRF の対策で、Origin と比べる */
  appOrigin: string;
  /** API の前にある、X-Forwarded-For に address を足す proxy の数 */
  trustedProxyHops: number;
  dbControlPoolMax: number;
  /** 共通 DB のうち、ログインの処理だけが使う分 */
  dbLoginPoolMax: number;
  dbTenantPoolMax: number;
  files: {
    bucket: string;
    /** ブラウザーに渡す URL の endpoint。AWS では指定しない */
    publicEndpoint: string | undefined;
  };
}

const EnvSchema = z.object({
  APP_ORIGIN: origin.optional(),
  TRUSTED_PROXY_HOPS: integer(0, 5).optional(),
  DB_CONTROL_POOL_MAX: poolMax.default(2),
  DB_LOGIN_POOL_MAX: poolMax.default(2),
  DB_TENANT_POOL_MAX: poolMax.default(4),
  FILES_BUCKET: bucketName,
  S3_PUBLIC_ENDPOINT_URL: z.string().optional(),
});

/** ブラウザーは、host の port から Floci に届く。コンテナ名は使えない */
const LOCAL_PUBLIC_ENDPOINT = /^http:\/\/127\.0\.0\.1:\d{1,5}$/;

export function loadApiConfig(
  env: Env,
  readFile: (path: string) => string = readTextFile,
): ApiConfig {
  const server = loadConfig(env);
  const connection = loadConnectionConfig(env, readFile);
  const data = parseEnv(EnvSchema, env);
  let { APP_ORIGIN: appOrigin, TRUSTED_PROXY_HOPS: trustedProxyHops } = data;
  if (connection.aws.target === 'local') {
    appOrigin ??= 'http://127.0.0.1:5173';
    trustedProxyHops ??= 0;
  }
  // AWS では、誤った既定値で動かさない
  if (appOrigin === undefined || trustedProxyHops === undefined) {
    throw new Error('AWS_TARGET=aws では、APP_ORIGIN と TRUSTED_PROXY_HOPS が必要です');
  }
  if (connection.aws.target === 'aws' && !appOrigin.startsWith('https:')) {
    throw new Error('AWS_TARGET=aws の APP_ORIGIN は https にしてください');
  }
  // CloudFront と ALB の 2 段。少ないと、接続元が proxy の address になる
  if (connection.aws.target === 'aws' && trustedProxyHops < 2) {
    throw new Error('AWS_TARGET=aws の TRUSTED_PROXY_HOPS は 2 以上にしてください');
  }
  const publicEndpoint = data.S3_PUBLIC_ENDPOINT_URL;
  if (connection.aws.target === 'aws') {
    if (publicEndpoint !== undefined) {
      throw new Error('AWS_TARGET=aws では、S3_PUBLIC_ENDPOINT_URL を指定できません');
    }
  } else if (publicEndpoint === undefined || !LOCAL_PUBLIC_ENDPOINT.test(publicEndpoint)) {
    throw new Error(
      'AWS_TARGET=local では、S3_PUBLIC_ENDPOINT_URL に http://127.0.0.1:<port> が必要です',
    );
  }
  return {
    ...server,
    ...connection,
    appOrigin,
    trustedProxyHops,
    dbControlPoolMax: data.DB_CONTROL_POOL_MAX,
    dbLoginPoolMax: data.DB_LOGIN_POOL_MAX,
    dbTenantPoolMax: data.DB_TENANT_POOL_MAX,
    files: { bucket: data.FILES_BUCKET, publicEndpoint },
  };
}

export function loadApiConfigFromProcess(): ApiConfig {
  return loadApiConfig(process.env);
}
