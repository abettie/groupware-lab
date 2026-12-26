import { describe, expect, it } from 'vitest';
import { awsEnv, dockerEnv, execEnv, terraformEnv } from './env.ts';

const parent = {
  PATH: '/bin',
  HOME: '/home/user',
  AWS_PROFILE: 'other',
  AWS_ACCESS_KEY_ID: 'other',
  AWS_ENDPOINT_URL: 'http://example.invalid',
  AWS_SESSION_TOKEN: 'other',
  DB_HOST: 'old',
  PGHOSTADDR: 'old',
  DOCKER_HOST: 'tcp://example.invalid',
  COMPOSE_FILE: 'other.yaml',
  TF_CLI_ARGS: '-destroy',
  NO_PROXY: '*',
};
const endpoint = 'http://127.0.0.1:4666';

describe('子の環境', () => {
  it('aws には、列挙した変数だけを渡す', () => {
    const env = awsEnv(parent, '/repo/.local/home', endpoint);
    expect(env).toMatchObject({
      PATH: '/bin',
      HOME: '/repo/.local/home',
      AWS_ACCESS_KEY_ID: 'test',
      AWS_ENDPOINT_URL: endpoint,
      AWS_CONFIG_FILE: '/dev/null',
      AWS_SHARED_CREDENTIALS_FILE: '/dev/null',
      HTTPS_PROXY: 'http://127.0.0.1:1',
    });
    for (const name of ['AWS_PROFILE', 'AWS_SESSION_TOKEN', 'TF_CLI_ARGS', 'NO_PROXY']) {
      expect(env).not.toHaveProperty(name);
    }
  });

  it('terraform の init だけは proxy を付けない', () => {
    const home = '/repo/.local/home';
    expect(terraformEnv(parent, home, endpoint)).toHaveProperty('HTTPS_PROXY');
    const init = terraformEnv(parent, home, endpoint, { registry: true });
    expect(init).not.toHaveProperty('HTTPS_PROXY');
    expect(init['TF_VAR_endpoint']).toBe(endpoint);
    expect(init['TF_PLUGIN_CACHE_DIR']).toBe('/home/user/.cache/groupware-lab/terraform-plugins');
  });

  it('docker に接続先を変える変数を渡さない', () => {
    expect(dockerEnv(parent)).toEqual({ PATH: '/bin', HOME: '/home/user' });
  });

  it('exec は親の AWS_*、DB_*、PG* を除いて、file の値を入れる', () => {
    const env = execEnv(parent, { AWS_ACCESS_KEY_ID: 'test' }, { PGUSER: 'gwmaster' });
    expect(env['AWS_ACCESS_KEY_ID']).toBe('test');
    expect(env['PGUSER']).toBe('gwmaster');
    expect(env['NO_PROXY']).toBe('*,127.0.0.1,localhost');
    expect(env['no_proxy']).toBe(env['NO_PROXY']);
    expect(env['PATH']).toBe('/bin');
    for (const name of ['AWS_PROFILE', 'AWS_SESSION_TOKEN', 'DB_HOST', 'PGHOSTADDR']) {
      expect(env).not.toHaveProperty(name);
    }
  });
});
