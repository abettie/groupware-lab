import { describe, expect, it } from 'vitest';
import { accountProblems, targetProblems, type Observed, type Target } from './guard.ts';

const target: Target = {
  endpoint: 'http://127.0.0.1:4666',
  apiPort: 4666,
  image: 'floci/floci:2.7.0@sha256:abc',
  gatewayImage: 'nginx:1.29.4-alpine@sha256:def',
  version: '2.7.0',
  root: '/repo',
};
const binding = { containerPort: '4566/tcp', hostIp: '127.0.0.1', hostPort: '4666' };
const container = { running: true, image: target.image, bindings: [] };
const gateway = { running: true, image: target.gatewayImage, bindings: [binding] };
const health = { status: 200, body: '{"status":"UP","version":"2.7.0"}' };
const observed: Observed = { container, gateway, workingDirs: ['/repo', '/repo'], health };

describe('targetProblems', () => {
  it('すべて一致すれば問題なし', () => {
    expect(targetProblems(target, observed)).toEqual([]);
  });

  it.each<[string, Partial<Target>, Partial<Observed>]>([
    ['実 AWS の endpoint', { endpoint: 'https://sts.amazonaws.com' }, {}],
    ['別の slot の port', { endpoint: 'http://127.0.0.1:4566' }, {}],
    ['コンテナがない', {}, { container: null }],
    ['停止している', {}, { container: { ...container, running: false } }],
    ['image が違う', {}, { container: { ...container, image: 'other' } }],
    ['Floci の API を直接公開', {}, { container: { ...container, bindings: [binding] } }],
    ['gateway がない', {}, { gateway: null }],
    ['gateway の image が違う', {}, { gateway: { ...gateway, image: 'other' } }],
    ['公開していない', {}, { gateway: { ...gateway, bindings: [] } }],
    [
      '外に公開している',
      {},
      { gateway: { ...gateway, bindings: [binding, { ...binding, hostIp: '0.0.0.0' }] } },
    ],
    [
      '別の port に公開している',
      {},
      { gateway: { ...gateway, bindings: [{ ...binding, hostPort: '4566' }] } },
    ],
    ['別の場所で起動した', {}, { workingDirs: ['/other/clone'] }],
    ['health に応答がない', {}, { health: null }],
    ['redirect', {}, { health: { status: 302, body: health.body } }],
    ['Floci でない応答', {}, { health: { status: 200, body: '<html>' } }],
    ['version が違う', {}, { health: { status: 200, body: '{"version":"9"}' } }],
  ])('%s', (_, targetChange, observedChange) => {
    const problems = targetProblems(
      { ...target, ...targetChange },
      { ...observed, ...observedChange },
    );
    expect(problems).toHaveLength(1);
  });
});

describe('accountProblems', () => {
  it('000000000000 だけを許可する', () => {
    expect(accountProblems('000000000000')).toEqual([]);
    expect(accountProblems('other-account')).toHaveLength(1);
    expect(accountProblems(undefined)).toHaveLength(1);
  });
});
