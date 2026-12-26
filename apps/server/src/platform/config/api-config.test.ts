import { describe, expect, it } from 'vitest';
import { loadApiConfig } from './api-config.ts';

const local = {
  DB_HOST: '127.0.0.1',
  DB_PORT: '7001',
  DB_CA: 'ca',
  AWS_REGION: 'ap-northeast-1',
  AWS_ENDPOINT_URL: 'http://127.0.0.1:4566',
};
const aws = {
  DB_HOST: 'db.internal.example',
  DB_PORT: '5432',
  DB_CA: 'ca',
  AWS_REGION: 'ap-northeast-1',
  AWS_TARGET: 'aws',
  APP_ORIGIN: 'https://app.example',
  TRUSTED_PROXY_HOPS: '2',
};

describe('loadApiConfig', () => {
  it('local の既定値', () => {
    expect(loadApiConfig(local)).toMatchObject({
      appOrigin: 'http://127.0.0.1:5173',
      trustedProxyHops: 0,
      dbControlPoolMax: 2,
      dbLoginPoolMax: 2,
      dbTenantPoolMax: 4,
    });
  });

  it('AWS の値', () => {
    expect(loadApiConfig(aws)).toMatchObject({
      appOrigin: 'https://app.example',
      trustedProxyHops: 2,
    });
  });

  it('master の認証情報は読まない', () => {
    const config = loadApiConfig({ ...local, PGUSER: 'master', PGPASSWORD: 'secret' });

    expect(JSON.stringify(config)).not.toMatch(/master|secret/);
  });

  it.each(['APP_ORIGIN', 'TRUSTED_PROXY_HOPS'])('AWS では %s が必要', (name) => {
    expect(() => loadApiConfig({ ...aws, [name]: undefined })).toThrow('必要です');
  });

  it('AWS の APP_ORIGIN は https だけ', () => {
    expect(() => loadApiConfig({ ...aws, APP_ORIGIN: 'http://app.example' })).toThrow('https');
  });

  it.each(['0', '1'])('AWS の TRUSTED_PROXY_HOPS が %s なら起動しない', (value) => {
    expect(() => loadApiConfig({ ...aws, TRUSTED_PROXY_HOPS: value })).toThrow('2 以上');
  });

  it.each([
    ['APP_ORIGIN', 'https://app.example/'],
    ['APP_ORIGIN', 'https://app.example/path'],
    ['APP_ORIGIN', 'https://APP.example'],
    ['APP_ORIGIN', 'https://app.example:443'],
    ['APP_ORIGIN', 'file:///tmp'],
    ['APP_ORIGIN', 'null'],
    ['TRUSTED_PROXY_HOPS', '6'],
    ['TRUSTED_PROXY_HOPS', '-1'],
    ['TRUSTED_PROXY_HOPS', ''],
    ['DB_TENANT_POOL_MAX', '0'],
    ['DB_LOGIN_POOL_MAX', '0'],
    ['DB_LOGIN_POOL_MAX', '41'],
  ])('%s の %j は起動しない', (name, value) => {
    expect(() => loadApiConfig({ ...aws, [name]: value })).toThrow(name);
  });
});
