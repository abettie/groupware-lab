import { safePath, type AppPath } from '../ui/index.ts';

/** システム管理の画面の path か。router は大文字と小文字を区別しない */
export function isSystemPath(pathname: string): boolean {
  return /^\/system(\/|$)/i.test(pathname);
}

/** router は % の符号を戻してから route を探すため、path は戻した形で調べる。戻せなければそのまま */
export function decodePathname(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/** ログインした後の移り先。このアプリの中で、allows が通す画面でなければ fallback にする */
export function resolveReturnPath(
  value: unknown,
  {
    origin,
    fallback,
    allows,
  }: { origin: string; fallback: AppPath; allows: (pathname: string) => boolean },
): AppPath {
  if (typeof value !== 'string' || !value.startsWith('/')) return fallback;
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin) return fallback;
    // router は % の符号を戻してから route を探すため、戻した形でも調べる
    if (!allows(decodeURIComponent(url.pathname))) return fallback;
    const path = `${url.pathname}${url.search}${url.hash}` as AppPath;
    return safePath(path) === path ? path : fallback;
  } catch {
    return fallback;
  }
}
