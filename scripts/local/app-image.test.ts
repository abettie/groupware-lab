import { describe, expect, it } from 'vitest';
import { imageTag } from './app-image.ts';
import { slotConfig } from './config.ts';

const hex = '0123456789abcdef'.repeat(4);

describe('imageTag', () => {
  it('slot ごとの名前と、ID の先頭 12 桁を使う', () => {
    expect(imageTag(slotConfig(1), `sha256:${hex}\n`)).toBe('gwlab-1-app:0123456789ab');
  });

  it.each(['', hex, 'sha256:abc', `sha256:${hex}0`])('ID が %j なら失敗する', (id) => {
    expect(() => imageTag(slotConfig(0), id)).toThrow('ID');
  });
});
