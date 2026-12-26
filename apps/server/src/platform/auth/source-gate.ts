// 接続元ごとの、DB と hash の枠より前の制限(docs/design/detail/auth.md 5 章)。
// 1 つの接続元が、共通 DB の接続と hash の枠を使い切れないようにする。process ごとに持つ
import type { AuthLimits } from './limits.ts';

export type Entry =
  /** busy は処理中の件数の超過。そうでなければ、覚えた制限 */
  | { readonly retryAfterSeconds: number; readonly busy: boolean }
  /** 処理が終わったら、必ず leave を 1 回呼ぶ */
  | { readonly retryAfterSeconds: null; leave(): void };

export interface SourceGate {
  enter(key: Buffer, now: Date): Entry;
  /** DB で分かった制限を、期限まで覚える */
  remember(key: Buffer, until: Date): void;
}

/** 同時の件数の超過は、すぐに空く */
const BUSY_RETRY_SECONDS = 5;

export function createSourceGate({ maxConcurrent, maxRemembered }: AuthLimits['source']) {
  const active = new Map<string, number>();
  /** 制限の期限。登録順に並ぶので、先頭が一番古い */
  const blocked = new Map<string, number>();

  return {
    enter(key, now) {
      const id = key.toString('hex');
      const until = blocked.get(id);
      if (until !== undefined) {
        const remaining = until - now.getTime();
        if (remaining > 0) return { retryAfterSeconds: Math.ceil(remaining / 1000), busy: false };
        blocked.delete(id);
      }
      const count = active.get(id) ?? 0;
      if (count >= maxConcurrent) return { retryAfterSeconds: BUSY_RETRY_SECONDS, busy: true };
      active.set(id, count + 1);
      return {
        retryAfterSeconds: null,
        leave() {
          const rest = (active.get(id) ?? 1) - 1;
          if (rest > 0) active.set(id, rest);
          else active.delete(id);
        },
      };
    },

    remember(key, until) {
      const id = key.toString('hex');
      blocked.delete(id);
      blocked.set(id, until.getTime());
      for (const oldest of blocked.keys()) {
        if (blocked.size <= maxRemembered) break;
        blocked.delete(oldest);
      }
    },
  } satisfies SourceGate;
}
