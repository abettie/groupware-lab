import { describe, expect, it } from 'vitest';
import { loadOpsConfig } from './index.ts';

const local = {
  DB_HOST: '127.0.0.1',
  DB_PORT: '5432',
  DB_CA_FILE: '/ca.pem',
  AWS_REGION: 'ap-northeast-1',
  AWS_ENDPOINT_URL: 'http://127.0.0.1:4666',
};
const load = (env: Record<string, string | undefined>) => loadOpsConfig(env, () => 'CA');

describe('loadOpsConfig', () => {
  it('local では、Floci の endpoint と DB の接続先を読む', () => {
    expect(load(local)).toEqual({
      db: { host: '127.0.0.1', port: 5432, tls: { ca: 'CA' } },
      aws: { region: 'ap-northeast-1', endpoint: 'http://127.0.0.1:4666', target: 'local' },
    });
  });

  it('master は、user と password がそろうときだけ持つ', () => {
    const password = 'x'.repeat(8);
    expect(load({ ...local, PGUSER: 'admin', PGPASSWORD: password }).master).toEqual({
      user: 'admin',
      password,
    });
    expect(load({ ...local, PGUSER: 'admin' })).not.toHaveProperty('master');
  });

  it('Floci の network の中の host を許す', () => {
    const env = { ...local, AWS_ENDPOINT_URL: 'http://gwlab-12-floci:4566' };
    expect(load(env).aws.endpoint).toBe('http://gwlab-12-floci:4566');
  });

  it.each([
    undefined,
    '',
    'https://127.0.0.1:4666',
    'http://127.0.0.1.example.com:4666',
    'http://127.0.0.1@example.com',
    'http://user:pass@127.0.0.1:4666',
    'http://gwlab-1-floci.example.com',
    'http://gwlab-x-floci',
    'http://localhost:4666',
    'https://ssm.ap-northeast-1.amazonaws.com',
  ])('local で AWS_ENDPOINT_URL=%s を拒否する', (value) => {
    expect(() => load({ ...local, AWS_ENDPOINT_URL: value })).toThrow('AWS_ENDPOINT_URL');
  });

  it('aws では endpoint を持たない', () => {
    const env = Object.fromEntries(
      Object.entries({ ...local, DB_HOST: 'db.example.com' }).filter(
        ([name]) => name !== 'AWS_ENDPOINT_URL',
      ),
    );
    expect(load({ ...env, AWS_TARGET: 'aws' }).aws).toEqual({
      region: 'ap-northeast-1',
      endpoint: undefined,
      target: 'aws',
    });
  });

  it.each(['AWS_ENDPOINT_URL', 'AWS_ENDPOINT_URL_SSM'])('aws で %s を拒否する', (name) => {
    const env = Object.fromEntries(
      Object.entries(local).filter(([key]) => key !== 'AWS_ENDPOINT_URL'),
    );
    expect(() => load({ ...env, AWS_TARGET: 'aws', [name]: 'http://127.0.0.1:1' })).toThrow(
      'AWS_TARGET=aws',
    );
  });

  const aws = { ...local, AWS_ENDPOINT_URL: undefined, AWS_TARGET: 'aws' };
  const awsEnv = (host: string) =>
    Object.fromEntries(
      Object.entries({ ...aws, DB_HOST: host }).filter(([, value]) => value !== undefined),
    );

  it('local では、Floci の network の中の DB_HOST を許す', () => {
    expect(load({ ...local, DB_HOST: 'gwlab-3-floci' }).db.host).toBe('gwlab-3-floci');
  });

  it.each([
    'db.example.com',
    'localhost',
    '127.0.0.2',
    '127.0.0.1.example.com',
    'gwlab-1-floci.example.com',
  ])('local で DB_HOST=%s を拒否する', (host) => {
    expect(() => load({ ...local, DB_HOST: host })).toThrow('DB_HOST');
  });

  it('aws では、AWS の DB_HOST を許す', () => {
    expect(load(awsEnv('db.example.com')).db.host).toBe('db.example.com');
  });

  it.each(['localhost', 'LOCALHOST', '127.0.0.1', '127.1', '0.0.0.0', '::1', 'gwlab-1-floci'])(
    'aws で DB_HOST=%s を拒否する',
    (host) => {
      expect(() => load(awsEnv(host))).toThrow('DB_HOST');
    },
  );

  it('CA は PEM の内容でも渡せる。file は読まない', () => {
    const env = { ...local, DB_CA_FILE: undefined, DB_CA: 'PEM' };
    expect(loadOpsConfig(env, () => 'unused').db.tls).toEqual({ ca: 'PEM' });
  });

  it.each([
    ['両方ある', { DB_CA: 'PEM' }],
    ['どちらもない', { DB_CA_FILE: undefined }],
  ])('CA の指定が%sと拒否する', (_, change) => {
    expect(() => load({ ...local, ...change })).toThrow('DB_CA_FILE');
  });

  it.each(['DB_HOST', 'DB_PORT', 'AWS_REGION'])('%s がなければ拒否する', (name) => {
    expect(() => load({ ...local, [name]: undefined })).toThrow(name);
  });

  it('エラーに値を含めない', () => {
    expect(() => load({ ...local, DB_PORT: 'secret-value' })).toThrow(
      expect.objectContaining({
        message: expect.not.stringContaining('secret-value') as string,
      }),
    );
  });
});
