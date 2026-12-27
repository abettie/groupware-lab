import { describe, expect, it } from 'vitest';
import { uploadWaitSeconds } from './upload-wait.ts';

const GiB = 1024 ** 3;
const HOUR = 60 * 60 * 1000;
const now = new Date('2030-01-02T00:00:00.000Z');
/** hours 時間前に始めた送信 */
const ago = (hours: number, sizeBytes = 1) => ({
  createdAt: new Date(now.getTime() - hours * HOUR),
  sizeBytes,
});
const many = (count: number, hours: number) => Array.from({ length: count }, () => ago(hours));

describe('uploadWaitSeconds', () => {
  it('数と大きさの上限ちょうどまでは、始められる', () => {
    expect(uploadWaitSeconds([], 0, now)).toBeUndefined();
    expect(uploadWaitSeconds(many(99, 1), 1, now)).toBeUndefined();
    expect(uploadWaitSeconds([ago(1, 18 * GiB)], 2 * GiB, now)).toBeUndefined();
  });

  it('数の超過は、一番古いものが期間を過ぎるまで', () => {
    expect(uploadWaitSeconds([ago(23), ...many(99, 1)], 1, now)).toBe(3600);
  });

  it('大きさの超過は、収まるまで古いものが期間を過ぎるのを待つ', () => {
    const recent = [ago(23, GiB), ago(20, GiB), ago(1, 18 * GiB)];
    expect(uploadWaitSeconds(recent, GiB, now)).toBe(3600);
    expect(uploadWaitSeconds(recent, 2 * GiB, now)).toBe(4 * 3600);
    expect(uploadWaitSeconds(recent, 3 * GiB, now)).toBe(23 * 3600);
  });

  it('数と大きさの両方が収まるまで待つ', () => {
    const recent = [ago(23), ...many(98, 2), ago(1, 20 * GiB - 99)];
    expect(uploadWaitSeconds(recent, 1, now)).toBe(3600);
    expect(uploadWaitSeconds(recent, 99, now)).toBe(22 * 3600);
  });

  it('秒は切り上げる', () => {
    const recent = [{ createdAt: new Date(now.getTime() - 24 * HOUR + 1), sizeBytes: 20 * GiB }];
    expect(uploadWaitSeconds(recent, 1, now)).toBe(1);
  });
});
