import { describe, expect, it } from 'vitest';
import { HealthOutput } from './health.ts';

describe('HealthOutput', () => {
  it('status が ok の応答を受け付ける', () => {
    expect(HealthOutput.safeParse({ status: 'ok' }).success).toBe(true);
  });

  it('未知の項目を拒否する', () => {
    expect(HealthOutput.safeParse({ status: 'ok', extra: 1 }).success).toBe(false);
  });
});

it('CI の失敗を確認する', () => {
  expect(1).toBe(2);
});
