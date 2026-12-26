import { describe, expect, it } from 'vitest';
import { createHashLimiter, type HashTicket } from './hash-limiter.ts';

function deferred() {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const reserve = (limiter: ReturnType<typeof createHashLimiter>): HashTicket => {
  const ticket = limiter.reserve();
  if (!ticket) throw new Error('空きがありません');
  return ticket;
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('createHashLimiter', () => {
  it('同時の実行は concurrency まで。待ちが満杯なら reserve は失敗する', async () => {
    const limiter = createHashLimiter({ concurrency: 2, maxWaiting: 1 });
    const gates = [deferred(), deferred(), deferred()];
    const started: number[] = [];
    const tickets = gates.map((gate, i) => ({ gate, i, ticket: reserve(limiter) }));
    const runs = tickets.map(({ gate, i, ticket }) =>
      ticket.run(() => {
        started.push(i);
        return gate.promise;
      }),
    );
    await tick();

    expect(started).toEqual([0, 1]);
    expect(limiter.reserve()).toBeUndefined();

    gates[0]?.resolve();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    gates[1]?.resolve();
    gates[2]?.resolve();
    await Promise.all(runs);
  });

  it('error の後も枠が戻り、release は何度呼んでも 1 回分', async () => {
    const limiter = createHashLimiter({ concurrency: 1, maxWaiting: 0 });
    const ticket = reserve(limiter);

    await expect(ticket.run(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    ticket.release();
    ticket.release();

    const next = reserve(limiter);
    expect(limiter.reserve()).toBeUndefined();
    await expect(next.run(() => Promise.resolve(1))).resolves.toBe(1);
  });

  it('待つ間に release しても、実行の枠を失わない', async () => {
    const limiter = createHashLimiter({ concurrency: 1, maxWaiting: 2 });
    const gate = deferred();
    const first = reserve(limiter).run(() => gate.promise);
    const waiting = reserve(limiter);
    let called = false;
    const cancelled = expect(
      waiting.run(() => {
        called = true;
        return Promise.resolve();
      }),
    ).rejects.toThrow('release');

    waiting.release();
    await cancelled;
    gate.resolve();
    await first;

    expect(called).toBe(false);
    await expect(reserve(limiter).run(() => Promise.resolve(2))).resolves.toBe(2);
  });
});
