import { describe, expect, it } from 'vitest';
import { defaultAuthLimits as limits } from './limits.ts';
import {
  countFixedWindow,
  countIp,
  countLoginId,
  ipBucket,
  type ThrottleState,
} from './throttle.ts';

const start = new Date('2026-01-01T00:00:00.000Z');
const at = (ms: number) => new Date(start.getTime() + ms);
const MINUTE = 60_000;
const empty: ThrottleState = { attemptCount: 0, windowStartedAt: start, blockedUntil: null };

describe('countLoginId', () => {
  it('5 回目から、1、2、4、8、15、15 分の制限が始まる', () => {
    let state = empty;
    let now = start;
    const blocks: (number | null)[] = [];
    for (let i = 0; i < 10; i++) {
      const count = countLoginId(state, now, limits.loginId);
      expect(count.rejectedForMs).toBeNull();
      blocks.push(count.startedBlockMs && count.startedBlockMs / MINUTE);
      state = count.state;
      now = state.blockedUntil ?? now;
    }

    expect(blocks).toEqual([null, null, null, null, 1, 2, 4, 8, 15, 15]);
  });

  it('制限中の試行は、回数も期限も変えない', () => {
    const state = { attemptCount: 5, windowStartedAt: start, blockedUntil: at(MINUTE) };

    const count = countLoginId(state, at(MINUTE - 1), limits.loginId);

    expect(count).toEqual({ state, rejectedForMs: 1, startedBlockMs: null });
    expect(count.state).toBe(state);
  });

  it('24 時間で数え直す。制限中は数え直さない', () => {
    const day = 24 * 60 * MINUTE;
    const state = { attemptCount: 9, windowStartedAt: start, blockedUntil: null };

    expect(countLoginId(state, at(day - 1), limits.loginId).state.attemptCount).toBe(10);
    expect(countLoginId(state, at(day), limits.loginId).state).toEqual({
      attemptCount: 1,
      windowStartedAt: at(day),
      blockedUntil: null,
    });
    const blocked = { ...state, blockedUntil: at(day + MINUTE) };
    expect(countLoginId(blocked, at(day), limits.loginId).rejectedForMs).toBe(MINUTE);
  });
});

describe('countIp', () => {
  it('100 回まで受け付け、101 回目から 15 分拒否する', () => {
    let state = empty;
    for (let i = 0; i < 100; i++) {
      const count = countIp(state, start, limits.ip);
      expect(count.rejectedForMs).toBeNull();
      state = count.state;
    }

    const over = countIp(state, start, limits.ip);
    expect(over).toMatchObject({ rejectedForMs: 15 * MINUTE, startedBlockMs: 15 * MINUTE });
    const during = countIp(over.state, at(MINUTE), limits.ip);
    expect(during).toMatchObject({ rejectedForMs: 14 * MINUTE, startedBlockMs: null });
    expect(during.state).toBe(over.state);
    expect(countIp(over.state, at(15 * MINUTE), limits.ip).state.attemptCount).toBe(1);
  });

  it('15 分で数え直す', () => {
    const state = { attemptCount: 100, windowStartedAt: start, blockedUntil: null };

    expect(countIp(state, at(15 * MINUTE - 1), limits.ip).rejectedForMs).not.toBeNull();
    expect(countIp(state, at(15 * MINUTE), limits.ip).rejectedForMs).toBeNull();
  });
});

describe('ipBucket', () => {
  it('IPv6 は /64 にまとめる', () => {
    const same = ['2001:db8:0:1::1', '2001:0DB8:0000:0001:ffff:ffff:ffff:ffff', '2001:db8:0:1::'];

    expect(new Set(same.map(ipBucket))).toEqual(new Set(['2001:db8:0:1::/64']));
    expect(ipBucket('2001:db8:0:2::1')).not.toBe(ipBucket('2001:db8:0:1::1'));
    expect(ipBucket('::1')).toBe('0:0:0:0::/64');
  });

  it('IPv4 はそのまま、分からなければ 1 つにまとめる', () => {
    expect(ipBucket('192.0.2.1')).toBe('192.0.2.1');
    expect(ipBucket(null)).toBe('unknown');
  });
});

describe('countFixedWindow', () => {
  const window = { maxAttempts: 2, windowMs: 60 * MINUTE };

  it('最初の試行からの期間で数え、超えた試行は状態を変えない', () => {
    const first = countFixedWindow(empty, start, window).state;
    const second = countFixedWindow(first, at(10 * MINUTE), window).state;

    const over = countFixedWindow(second, at(20 * MINUTE), window);

    expect(over.rejectedForMs).toBe(40 * MINUTE);
    expect(over.state).toBe(second);
    const next = countFixedWindow(second, at(60 * MINUTE), window);
    expect(next.rejectedForMs).toBeNull();
    expect(next.state).toMatchObject({ attemptCount: 1, windowStartedAt: at(60 * MINUTE) });
  });
});
