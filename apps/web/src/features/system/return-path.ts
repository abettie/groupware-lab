import { isSystemPath, resolveReturnPath } from '../../shared/auth/return-path.ts';
import type { AppPath } from '../../shared/ui/index.ts';

export function isSystemLoginPath(pathname: string): boolean {
  // router は大文字と小文字を区別しない
  return /^\/system\/login(\/|$)/i.test(pathname);
}

/** ログインした後の移り先。システム管理の、ログインした後の画面に限る */
export function systemReturnPath(value: unknown, origin = window.location.origin): AppPath {
  return resolveReturnPath(value, {
    origin,
    fallback: '/system/tenants',
    allows: (pathname) =>
      isSystemPath(pathname) &&
      !isSystemLoginPath(pathname) &&
      !/^\/system(\/?$|\/password\/set(\/|$))/i.test(pathname),
  });
}
