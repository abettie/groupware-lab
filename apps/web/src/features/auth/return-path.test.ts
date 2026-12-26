import { describe, expect, it } from 'vitest';
import { isLoginPath, returnPath } from './return-path.ts';

const origin = 'http://127.0.0.1:5173';

describe('returnPath', () => {
  it.each(['/', '/posts', '/posts/1?tab=a&q=%E3%81%82#c2', '/loginfo', '/systems', '/a?to=/login'])(
    '%j はそのまま',
    (value) => {
      expect(returnPath(value, origin)).toBe(value);
    },
  );

  it.each([
    undefined,
    null,
    1,
    { pathname: '/posts' },
    ['/posts'],
    '',
    'posts',
    'https://evil.example/posts',
    `${origin}/posts`,
    'javascript:alert(1)',
    '//evil.example',
    '/\\evil.example',
    '/\t/evil.example',
    '/.//evil.example',
    '/a/..//evil.example',
    '/login',
    '/login/alpha',
    '/LOGIN',
    '/login?x=1',
    '/a/../login',
    '/%6Cogin',
    '/system',
    '/system/tenants',
    '/%E3',
  ])('%j は / にする', (value) => {
    expect(returnPath(value, origin)).toBe('/');
  });
});

describe('isLoginPath', () => {
  it.each(['/login', '/login/', '/login/alpha', '/Login'])('%j はログイン画面', (path) => {
    expect(isLoginPath(path)).toBe(true);
  });

  it.each(['/', '/loginfo', '/a/login'])('%j は違う', (path) => {
    expect(isLoginPath(path)).toBe(false);
  });
});
