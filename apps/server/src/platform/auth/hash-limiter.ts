// hash の計算はメモリーと CPU を使うので、同時の数と、待つ数を制限する

export interface HashTicket {
  /** 順番を待って実行する */
  run<T>(fn: () => Promise<T>): Promise<T>;
  /** 必ず呼ぶ。2 回目以降は何もしない */
  release(): void;
}

export interface HashLimiter {
  /** 空きがなければ undefined */
  reserve(): HashTicket | undefined;
}

interface Waiter {
  start(): void;
  cancel(): void;
}

export function createHashLimiter({
  concurrency,
  maxWaiting,
}: {
  concurrency: number;
  maxWaiting: number;
}): HashLimiter {
  let reserved = 0;
  let running = 0;
  const queue: Waiter[] = [];
  const next = () => {
    while (running < concurrency) {
      const waiter = queue.shift();
      if (!waiter) return;
      running += 1;
      waiter.start();
    }
  };

  return {
    reserve() {
      if (reserved >= concurrency + maxWaiting) return undefined;
      reserved += 1;
      let released = false;
      let waiting: Waiter | undefined;
      return {
        async run(fn) {
          if (released) throw new Error('release した ticket は使えません');
          await new Promise<void>((resolve, reject) => {
            waiting = {
              start: () => {
                waiting = undefined;
                resolve();
              },
              cancel: () => {
                reject(new Error('順番を待つ間に release しました'));
              },
            };
            queue.push(waiting);
            next();
          });
          try {
            return await fn();
          } finally {
            running -= 1;
            next();
          }
        },
        release() {
          if (released) return;
          released = true;
          reserved -= 1;
          if (waiting) {
            queue.splice(queue.indexOf(waiting), 1);
            waiting.cancel();
            waiting = undefined;
          }
        },
      };
    },
  };
}
