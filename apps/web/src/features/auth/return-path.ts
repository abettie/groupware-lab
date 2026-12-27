import { isSystemPath, resolveReturnPath } from '../../shared/auth/return-path.ts';
import type { AppPath } from '../../shared/ui/index.ts';

export function isLoginPath(pathname: string): boolean {
  // router は大文字と小文字を区別しない
  return /^\/login(\/|$)/i.test(pathname);
}

/** ログインした後の移り先。このアプリのテナントの画面でなければ `/` にする */
export function returnPath(value: unknown, origin = window.location.origin): AppPath {
  return resolveReturnPath(value, {
    origin,
    fallback: '/',
    allows: (pathname) => !isLoginPath(pathname) && !isSystemPath(pathname),
  });
}
