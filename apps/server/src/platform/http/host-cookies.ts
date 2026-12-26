import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

/** `__Host-` を付けた cookie。名前は接頭辞なしで指定する */
export interface HostCookies {
  get(name: string): string | undefined;
  set(name: string, value: string, maxAgeSeconds: number): void;
  delete(name: string): void;
}

// http://127.0.0.1 でもブラウザーは Secure の cookie を受け付けるので、環境で分けない
const attributes = {
  prefix: 'host',
  path: '/',
  secure: true,
  httpOnly: true,
  sameSite: 'Lax',
} as const;

export function createHostCookies(c: Context): HostCookies {
  return Object.freeze({
    get: (name: string) => getCookie(c, name, 'host'),
    set(name: string, value: string, maxAgeSeconds: number) {
      setCookie(c, name, value, { ...attributes, maxAge: maxAgeSeconds });
    },
    delete(name: string) {
      deleteCookie(c, name, attributes);
    },
  });
}
