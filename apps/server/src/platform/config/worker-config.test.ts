import { describe, expect, it } from 'vitest';
import { loadWorkerConfig } from './index.ts';

const local = {
  DB_HOST: '127.0.0.1',
  DB_PORT: '5432',
  DB_CA: 'PEM',
  AWS_REGION: 'ap-northeast-1',
  AWS_ENDPOINT_URL: 'http://127.0.0.1:4666',
  MAIL_FROM: 'no-reply@groupware.example.com',
  APP_ORIGIN: 'http://127.0.0.1:5173',
  FILES_BUCKET: 'gwlab-files',
};
const aws = {
  ...local,
  AWS_TARGET: 'aws',
  AWS_ENDPOINT_URL: undefined,
  DB_HOST: 'db.example.com',
  APP_ORIGIN: 'https://app.example.com',
};
// aws では AWS_ENDPOINT_URL の名前があるだけで拒否するので、取り除く
const load = (env: Record<string, string | undefined>) =>
  loadWorkerConfig(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)));

describe('loadWorkerConfig', () => {
  it('DB、AWS、送信元、画面の origin を読む', () => {
    expect(load(local)).toEqual({
      db: { host: '127.0.0.1', port: 5432, tls: { ca: 'PEM' } },
      aws: { region: 'ap-northeast-1', endpoint: 'http://127.0.0.1:4666', target: 'local' },
      mail: { from: 'no-reply@groupware.example.com' },
      appOrigin: 'http://127.0.0.1:5173',
      dbControlPoolMax: 2,
      dbTenantPoolMax: 4,
      files: { bucket: 'gwlab-files' },
    });
    expect(load(aws).appOrigin).toBe('https://app.example.com');
  });

  it('pool の大きさは、API と同じ名前で変える', () => {
    const env = { ...local, DB_CONTROL_POOL_MAX: '3', DB_TENANT_POOL_MAX: '6' };
    expect(load(env)).toMatchObject({ dbControlPoolMax: 3, dbTenantPoolMax: 6 });
    for (const name of ['DB_CONTROL_POOL_MAX', 'DB_TENANT_POOL_MAX']) {
      expect(() => load({ ...local, [name]: '41' })).toThrow(name);
    }
  });

  it('接続先の検証は ops と同じ', () => {
    expect(() => load({ ...local, AWS_ENDPOINT_URL: 'http://example.com' })).toThrow(
      'AWS_ENDPOINT_URL',
    );
    expect(() => load({ ...aws, AWS_ENDPOINT_URL_SESV2: 'http://127.0.0.1:1' })).toThrow(
      'AWS_TARGET=aws',
    );
    expect(() => load({ ...local, DB_HOST: 'db.example.com' })).toThrow('DB_HOST');
  });

  it.each([
    undefined,
    '',
    'no-reply',
    'a@example.com,b@example.com',
    'Name <a@example.com>',
    'a@example.com\r\nBcc: b@example.com',
  ])('MAIL_FROM=%j を拒否する', (value) => {
    expect(() => load({ ...local, MAIL_FROM: value })).toThrow('MAIL_FROM');
  });

  it.each([
    undefined,
    '',
    'app.example.com',
    'https://app.example.com/',
    'https://app.example.com/path',
    'https://app.example.com?a=1',
    'https://user@app.example.com',
    'javascript:alert(1)',
  ])('APP_ORIGIN=%j を拒否する', (value) => {
    expect(() => load({ ...local, APP_ORIGIN: value })).toThrow('APP_ORIGIN');
  });

  it.each([undefined, '', 'Files', 'a/b'])('FILES_BUCKET=%j を拒否する', (value) => {
    expect(() => load({ ...local, FILES_BUCKET: value })).toThrow('FILES_BUCKET');
  });

  it('aws では、APP_ORIGIN は https だけ', () => {
    expect(() => load({ ...aws, APP_ORIGIN: 'http://app.example.com' })).toThrow('https');
  });
});
