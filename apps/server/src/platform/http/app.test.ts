import { describe, expect, it } from 'vitest';
import { createApp } from './app.ts';
import { testOptions } from './test-options.ts';

const securityHeaders = {
  'content-security-policy':
    "default-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
  'strict-transport-security': 'max-age=15552000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

function directives(value: string | null): string[] {
  return (value ?? '')
    .split(';')
    .map((part) => part.trim())
    .sort();
}

function expectSecurityHeaders(headers: Headers) {
  const { 'content-security-policy': csp, ...others } = securityHeaders;
  expect(directives(headers.get('content-security-policy'))).toEqual(directives(csp));
  for (const [name, value] of Object.entries(others)) {
    expect(headers.get(name), name).toBe(value);
  }
  expect(headers.get('access-control-allow-origin')).toBeNull();
}

describe('createApp', () => {
  it('GET /api/health は ok を返す', async () => {
    const res = await createApp(testOptions).request('/api/health');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(res.headers);
  });

  it('存在しない API の応答にも固定のヘッダーを付ける', async () => {
    const res = await createApp(testOptions).request('/api/unknown');

    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expectSecurityHeaders(res.headers);
  });

  it('API 以外には no-store を付けない', async () => {
    const res = await createApp(testOptions).request('/unknown');

    expect(res.headers.get('cache-control')).toBeNull();
    expectSecurityHeaders(res.headers);
  });

  it('connect-src は、自分とファイルを送る origin だけ', async () => {
    const uploadOrigin = 'https://files.s3.ap-northeast-1.amazonaws.com';
    const res = await createApp({ ...testOptions, uploadOrigin }).request('/');

    expect(directives(res.headers.get('content-security-policy'))).toContain(
      `connect-src 'self' ${uploadOrigin}`,
    );
  });
});
