import { filePurposes, maxUploadParts, uploadPartSize } from '@groupware-lab/contract/common/file';
import { describe, expect, it } from 'vitest';
import { partCountOf, partSizeOf } from './parts.ts';

const sizesOf = (size: number) =>
  Array.from({ length: partCountOf(size) }, (_, i) => partSizeOf(size, i + 1));

describe('part の計算', () => {
  it.each([
    [0, [0]],
    [1, [1]],
    [uploadPartSize, [uploadPartSize]],
    [uploadPartSize + 1, [uploadPartSize, 1]],
    [uploadPartSize * 2, [uploadPartSize, uploadPartSize]],
  ])('%i byte', (size, expected) => {
    expect(sizesOf(size)).toEqual(expected);
  });

  it('上限の大きさは、part の上限の数に収まる', () => {
    expect(partCountOf(filePurposes.file.maxBytes)).toBe(maxUploadParts);
  });
});
