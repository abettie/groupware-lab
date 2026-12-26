import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DateString,
  formatDate,
  formatDateTime,
  formatMonth,
  formatPeriod,
  formatTime,
  fromJst,
  InstantString,
  MonthString,
  toJstDate,
  toJstMonth,
  toJstTime,
} from './datetime.ts';

describe.each(['UTC', 'America/New_York', 'Pacific/Kiritimati'])('日時(TZ=%s)', (zone) => {
  beforeEach(() => {
    vi.stubEnv('TZ', zone);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('日本時間で表示する', () => {
    const iso = '2026-12-26T01:00:00.000Z';

    expect(formatDateTime(iso)).toBe('2026/12/26(土) 10:00');
    expect(formatDate('2026-12-26')).toBe('2026/12/26(土)');
    expect(formatMonth('2026-12')).toBe('2026年12月');
    expect(formatMonth('2027-01')).toBe('2027年1月');
    expect(formatTime(iso)).toBe('10:00');
  });

  it('日本時間の日付の区切りで変換する', () => {
    const iso = '2026-12-31T15:00:00.000Z';

    expect([toJstDate(iso), toJstTime(iso), toJstMonth(iso)]).toEqual([
      '2027-01-01',
      '00:00',
      '2027-01',
    ]);
    expect(fromJst('2027-01-01', '00:00')).toBe(iso);
    expect(fromJst('2026-03-08', '02:30')).toBe('2026-03-07T17:30:00.000Z');
  });

  it.each([
    ['2026-12-26T01:00:00.000Z', '2026-12-26T02:00:00.000Z', '2026/12/26(土) 10:00〜11:00'],
    ['2026-12-26T13:00:00.000Z', '2026-12-26T15:00:00.000Z', '2026/12/26(土) 22:00〜24:00'],
    [
      '2026-12-26T13:00:00.000Z',
      '2026-12-26T16:00:00.000Z',
      '2026/12/26(土) 22:00〜2026/12/27(日) 01:00',
    ],
    [
      '2026-12-26T13:00:00.000Z',
      '2026-12-27T15:00:00.000Z',
      '2026/12/26(土) 22:00〜2026/12/28(月) 00:00',
    ],
  ])('期間 %s 〜 %s', (start, end, expected) => {
    expect(formatPeriod(start, end)).toBe(expected);
  });
});

describe('不正な入力', () => {
  it.each([
    () => formatDate('2026-02-30'),
    () => formatDate('2026/02/01'),
    () => formatMonth('2026-13'),
    () => formatDateTime('2026-12-26T01:00:00Z'),
    () => toJstDate('2026-12-26T01:00:00.000+09:00'),
    () => fromJst('2026-12-26', '25:00'),
    () => fromJst('2026-12-26', '9:00'),
    () => fromJst('2026-02-29', '09:00'),
  ])('RangeError にする: %s', (run) => {
    expect(run).toThrow(RangeError);
  });

  it('schema も同じ形式だけを通す', () => {
    expect(InstantString.safeParse('2026-12-26T01:00:00.000Z').success).toBe(true);
    expect(InstantString.safeParse('2026-12-26T01:00:00Z').success).toBe(false);
    expect(DateString.safeParse('2026-02-30').success).toBe(false);
    expect(MonthString.safeParse('2026-00').success).toBe(false);
  });
});
