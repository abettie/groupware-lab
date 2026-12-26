import { safePath, type AppPath } from '../../shared/ui/index.ts';

export function isLoginPath(pathname: string): boolean {
  // router は大文字と小文字を区別しない
  return /^\/login(\/|$)/i.test(pathname);
}

/** ログインした後の移り先。このアプリのテナントの画面でなければ `/` にする */
export function returnPath(value: unknown, origin = window.location.origin): AppPath {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/';
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin) return '/';
    // router は % の符号を戻してから route を探すため、戻した形でも調べる
    const pathname = decodeURIComponent(url.pathname);
    if (isLoginPath(pathname) || /^\/system(\/|$)/i.test(pathname)) return '/';
    return safePath(`${url.pathname}${url.search}${url.hash}` as AppPath);
  } catch {
    return '/';
  }
}
