// 接続元の IP address。client が送る値は偽れるので、信頼する proxy が足した位置だけを使う
import { isIP, isIPv4 } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context } from 'hono';

function peerAddress(c: Context): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    // app.request のテストには socket がない
    return undefined;
  }
}

/**
 * hops が 0 なら socket の相手。1 以上なら X-Forwarded-For の右から hops 番目。
 * 数が足りない場合は、偽れる左端や、proxy の address にしないで null にする
 */
export function readClientAddress(c: Context, hops: number): string | null {
  const value =
    hops === 0 ? peerAddress(c) : c.req.header('x-forwarded-for')?.split(',').at(-hops)?.trim();
  // zone ID(%eth0)の付いた address は、DB の inet に入らない
  if (value === undefined || !isIP(value) || value.includes('%')) return null;
  const mapped = /^::ffff:(.+)$/i.exec(value)?.[1];
  return mapped !== undefined && isIPv4(mapped) ? mapped : value;
}
