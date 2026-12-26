import { describe, expect, it } from 'vitest';
import { createSourceGate } from './source-gate.ts';

const now = new Date(0);
const after = (ms: number) => new Date(ms);
const key = (name: string) => Buffer.from(name);

describe('createSourceGate', () => {
  it('同時の件数は接続元ごと。leave で戻る', () => {
    const gate = createSourceGate({ maxConcurrent: 2, maxRemembered: 10 });
    const first = gate.enter(key('a'), now);
    gate.enter(key('a'), now);

    expect(gate.enter(key('a'), now)).toEqual({ retryAfterSeconds: 5, busy: true });
    expect(gate.enter(key('b'), now).retryAfterSeconds).toBeNull();
    if (first.retryAfterSeconds === null) first.leave();
    expect(gate.enter(key('a'), now).retryAfterSeconds).toBeNull();
  });

  it('覚えた制限は期限まで。残り時間を返す', () => {
    const gate = createSourceGate({ maxConcurrent: 1, maxRemembered: 10 });
    gate.remember(key('a'), after(10_000));

    expect(gate.enter(key('a'), after(500))).toEqual({ retryAfterSeconds: 10, busy: false });
    expect(gate.enter(key('a'), after(9_999))).toEqual({ retryAfterSeconds: 1, busy: false });
    expect(gate.enter(key('a'), after(10_000)).retryAfterSeconds).toBeNull();
  });

  it('最大の件数を超えたら、古いものから忘れる', () => {
    const gate = createSourceGate({ maxConcurrent: 1, maxRemembered: 2 });
    for (const name of ['a', 'b', 'a', 'c']) gate.remember(key(name), after(10_000));

    const rejected = ['a', 'b', 'c'].map(
      (name) => gate.enter(key(name), now).retryAfterSeconds !== null,
    );

    // a は覚え直したので、b が一番古い
    expect(rejected).toEqual([true, false, true]);
  });
});
