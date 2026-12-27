import { describe, expect, it } from 'vitest';
import { isSystemLoginPath, systemReturnPath } from './return-path.ts';

const origin = 'http://127.0.0.1:5173';

describe('systemReturnPath', () => {
  it.each([
    '/system/tenants',
    '/system/audit-logs',
    '/system/tenants?q=%E3%81%82#c2',
    '/system/loginfo',
    '/SYSTEM/tenants',
    '/system/tenants?to=/posts',
  ])('%j はそのまま', (value) => {
    expect(systemReturnPath(value, origin)).toBe(value);
  });

  it.each([
    undefined,
    null,
    1,
    { pathname: '/system/tenants' },
    '',
    'system/tenants',
    'https://evil.example/system/tenants',
    `${origin}/system/tenants`,
    'javascript:alert(1)',
    '//evil.example/system/tenants',
    '/\\evil.example',
    '/\t/evil.example',
    '/.//evil.example',
    '/',
    '/posts',
    '/systems/tenants',
    '/login',
    '/system',
    '/system/',
    '/system/login',
    '/system/login/x',
    '/SYSTEM/LOGIN',
    '/system/%6Cogin',
    '/system/password/set',
    '/system/Password/Set/',
    '/system/password/%73et',
    '/system/../posts',
    '/system/%2e%2e/posts',
    '/system/%E3',
  ])('%j はテナント管理にする', (value) => {
    expect(systemReturnPath(value, origin)).toBe('/system/tenants');
  });
});

describe('isSystemLoginPath', () => {
  it.each(['/system/login', '/system/login/', '/System/Login'])('%j はログイン画面', (path) => {
    expect(isSystemLoginPath(path)).toBe(true);
  });

  it.each(['/login', '/system/loginfo', '/system/tenants'])('%j は違う', (path) => {
    expect(isSystemLoginPath(path)).toBe(false);
  });
});
