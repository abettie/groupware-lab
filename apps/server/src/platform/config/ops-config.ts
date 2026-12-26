import { readFileSync } from 'node:fs';
import { z } from 'zod';

/** DB の server。tls の disabled はテストだけが使う */
export interface DbServer {
  host: string;
  port: number;
  tls: { ca: string } | 'disabled';
}

export interface OpsConfig {
  db: DbServer;
  aws: { region: string; endpoint: string | undefined; target: 'local' | 'aws' };
  /** RDS の master user。最初の設定(bootstrap)だけが使う */
  master?: { user: string; password: string };
}

const EnvSchema = z.object({
  DB_HOST: z.string().min(1),
  DB_PORT: z.string().regex(/^\d+$/).transform(Number).pipe(z.int().min(1).max(65535)),
  // CA の証明書は、file の path(local)か、PEM の内容(コンテナ)のどちらかで渡す
  DB_CA_FILE: z.string().min(1).optional(),
  DB_CA: z.string().min(1).optional(),
  PGUSER: z.string().optional(),
  PGPASSWORD: z.string().optional(),
  AWS_REGION: z.string().min(1),
  AWS_TARGET: z.enum(['local', 'aws']).default('local'),
});

type Env = Record<string, string | undefined>;

/** host から、または Floci の network の中から見た Floci */
const FLOCI_HOST = /^(127\.0\.0\.1|gwlab-\d+-floci)$/;
/** AWS にあるはずのない接続先 */
const LOCAL_HOST = /^(localhost|127\.|0\.0\.0\.0$|\[?::1?\]?$|gwlab-)/i;

/** Floci だけを許す */
function localEndpoint(value: string | undefined): string {
  const url = value === undefined || !URL.canParse(value) ? undefined : new URL(value);
  const local =
    url?.protocol === 'http:' &&
    url.username === '' &&
    url.password === '' &&
    FLOCI_HOST.test(url.hostname);
  if (!local) {
    throw new Error('AWS_TARGET=local では、AWS_ENDPOINT_URL に Floci の URL が必要です');
  }
  return url.origin;
}

export function loadOpsConfig(
  env: Env,
  readFile: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): OpsConfig {
  const result = EnvSchema.safeParse(env);
  if (!result.success) {
    // 値には秘密情報が入りうるため、変数名だけを出す
    const names = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new Error(`環境変数の値が正しくありません: ${names.join(', ')}`);
  }
  const { data } = result;

  // 実 AWS を誤って操作しない。local は endpoint を必須にし、aws では上書きを許さない
  if (
    data.AWS_TARGET === 'aws' &&
    Object.keys(env).some((name) => name.startsWith('AWS_ENDPOINT_URL'))
  ) {
    throw new Error('AWS_TARGET=aws では、AWS_ENDPOINT_URL* を指定できません');
  }
  const endpoint = data.AWS_TARGET === 'local' ? localEndpoint(env['AWS_ENDPOINT_URL']) : undefined;

  const host = data.DB_HOST;
  if (data.AWS_TARGET === 'local' ? !FLOCI_HOST.test(host) : LOCAL_HOST.test(host)) {
    throw new Error(`DB_HOST が AWS_TARGET=${data.AWS_TARGET} の接続先ではありません`);
  }
  const { DB_CA: pem, DB_CA_FILE: caFile } = data;
  if ((pem === undefined) === (caFile === undefined)) {
    throw new Error('DB_CA と DB_CA_FILE は、どちらか一方を指定してください');
  }

  const { PGUSER: user, PGPASSWORD: password } = data;
  return {
    db: { host, port: data.DB_PORT, tls: { ca: pem ?? readFile(caFile ?? '') } },
    aws: { region: data.AWS_REGION, endpoint, target: data.AWS_TARGET },
    ...(user && password ? { master: { user, password } } : {}),
  };
}

export function loadOpsConfigFromProcess(): OpsConfig {
  return loadOpsConfig(process.env);
}
