// 分割送信の part の計算
import { uploadPartSize } from '@groupware-lab/contract/common/file';

/** 0 byte も 1 part として送る */
export const partCountOf = (size: number) => Math.max(1, Math.ceil(size / uploadPartSize));

export function partSizeOf(size: number, partNumber: number): number {
  return partNumber < partCountOf(size)
    ? uploadPartSize
    : size - (partCountOf(size) - 1) * uploadPartSize;
}
