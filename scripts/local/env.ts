import { join } from 'node:path';
import { REGION } from './config.ts';

export type Env = Record<string, string>;
type Parent = Readonly<Record<string, string | undefined>>;

function pick(parent: Parent, names: string[]): Env {
  return Object.fromEntries(
    names.flatMap((name) => (parent[name] === undefined ? [] : [[name, parent[name]]])),
  );
}

/** 親の環境は引き継がず、必要な変数だけを渡す */
export function dockerEnv(parent: Parent, extra: Env = {}): Env {
  return { ...pick(parent, ['PATH', 'HOME', 'LANG', 'TMPDIR']), ...extra };
}

/** Floci に向ける AWS の設定。.env.local と、aws、terraform の実行で使う */
export function awsSettings(endpoint: string): Env {
  return {
    AWS_ENDPOINT_URL: endpoint,
    AWS_REGION: REGION,
    AWS_ACCESS_KEY_ID: 'test',
    AWS_SECRET_ACCESS_KEY: 'test',
    AWS_CONFIG_FILE: '/dev/null',
    AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
    AWS_EC2_METADATA_DISABLED: 'true',
  };
}

export function awsEnv(parent: Parent, home: string, endpoint: string): Env {
  return {
    ...pick(parent, ['PATH', 'LANG', 'TMPDIR']),
    HOME: home,
    ...awsSettings(endpoint),
    AWS_DEFAULT_REGION: REGION,
    AWS_PAGER: '',
    // endpoint は http。https の通信は実 AWS 向けしかないので、失敗させる
    HTTPS_PROXY: 'http://127.0.0.1:1',
  };
}

export function terraformEnv(
  parent: Parent,
  home: string,
  endpoint: string,
  { registry = false } = {},
): Env {
  const env: Env = {
    ...awsEnv(parent, home, endpoint),
    TF_VAR_endpoint: endpoint,
    TF_PLUGIN_CACHE_DIR: join(parent['HOME'] ?? home, '.cache/groupware-lab/terraform-plugins'),
    CHECKPOINT_DISABLE: '1',
  };
  // init は provider の取得で registry に届く必要がある
  if (registry) delete env['HTTPS_PROXY'];
  return env;
}

export function execEnv(parent: Parent, ...files: Env[]): Env {
  const inherited = Object.entries(parent).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined && !/^(AWS_|DB_|PG)/.test(entry[0]),
  );
  // 利用者の proxy は残すが、Floci と DB への通信は通さない
  const noProxy = [parent['NO_PROXY'], parent['no_proxy'], '127.0.0.1,localhost']
    .filter(Boolean)
    .join(',');
  const local = { NO_PROXY: noProxy, no_proxy: noProxy };
  return Object.assign(Object.fromEntries(inherited), local, ...files) as Env;
}
