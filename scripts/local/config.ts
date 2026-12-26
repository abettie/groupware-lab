import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const ACCOUNT_ID = '000000000000';
export const REGION = 'ap-northeast-1';
export const MAX_SLOT = 9;

export function slotConfig(slot: number) {
  const offset = slot * 100;
  return {
    slot,
    namespace: `gwlab-${String(slot)}`,
    apiPort: 4566 + offset,
    rdsPortBase: 7001 + offset,
    rdsPortMax: 7003 + offset,
    albHttpPort: 8080 + offset,
    albHttpsPort: 8443 + offset,
    appPort: 3000 + offset,
    webPort: 5173 + offset,
  };
}

export type SlotConfig = ReturnType<typeof slotConfig>;

export const endpointOf = (config: SlotConfig) => `http://127.0.0.1:${String(config.apiPort)}`;
export const flociContainer = (config: SlotConfig) => `${config.namespace}-floci`;
export const gatewayContainer = (config: SlotConfig) => `${config.namespace}-gateway`;

export function repoPaths(root: string) {
  const localDir = join(root, '.local');
  return {
    root,
    localDir,
    home: join(localDir, 'home'),
    state: join(localDir, 'terraform.tfstate'),
    initMarker: join(localDir, 'terraform-init'),
    ca: join(localDir, 'ca.pem'),
    envFile: join(root, '.env.local'),
    opsFile: join(root, '.env.local.ops'),
    compose: join(root, 'compose.yaml'),
    tfDir: join(root, 'infra/envs/local'),
  };
}

export type RepoPaths = ReturnType<typeof repoPaths>;

/** compose.yaml に digest つきで固定した image を、guard と psql でも使う */
export function composeImages(composeFile: string) {
  const text = readFileSync(composeFile, 'utf8');
  const find = (pattern: RegExp) => {
    const image = pattern.exec(text)?.[1];
    if (image === undefined) throw new Error('compose.yaml から image を読み取れません');
    return image;
  };
  return {
    floci: find(/image: (floci\/floci:\S+@sha256:[0-9a-f]{64})/),
    flociVersion: find(/image: floci\/floci:([0-9.]+)@/),
    gateway: find(/image: (nginx:\S+@sha256:[0-9a-f]{64})/),
    postgres: find(/RDS_DEFAULT_POSTGRES_IMAGE: (\S+@sha256:[0-9a-f]{64})/),
  };
}
