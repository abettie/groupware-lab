// 1 人が添付せずに送れる数と大きさの制限
import { storageLimits } from './limits.ts';

export interface UnattachedUpload {
  readonly createdAt: Date;
  readonly sizeBytes: number;
}

/**
 * size の送信を始められるまでの秒数。今始められるなら undefined。
 * recent は期間内の未添付の送信で、古い順。古いものから期間を過ぎて、数と大きさの両方が収まる時点を返す
 */
export function uploadWaitSeconds(
  recent: readonly UnattachedUpload[],
  size: number,
  now: Date,
): number | undefined {
  const { unattachedTtlMs, maxUnattachedUploads, maxUnattachedBytes } = storageLimits;
  let count = recent.length;
  let bytes = recent.reduce((sum, upload) => sum + upload.sizeBytes, 0);
  const fits = () => count < maxUnattachedUploads && bytes + size <= maxUnattachedBytes;
  if (fits()) return undefined;
  for (const upload of recent) {
    count -= 1;
    bytes -= upload.sizeBytes;
    if (fits()) {
      return Math.ceil((upload.createdAt.getTime() + unattachedTtlMs - now.getTime()) / 1000);
    }
  }
  // size だけで上限を超える場合。1 ファイルの上限が先に拒否するので、通常はない
  return unattachedTtlMs / 1000;
}
