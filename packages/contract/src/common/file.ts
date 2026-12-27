// ファイルの送信と取得の型と制限(docs/design/detail/file-storage.md)
import { z } from 'zod';
import { plainLine } from './text.ts';

const MiB = 1024 ** 2;

/** ファイルの用途と、1 ファイルの大きさの上限 */
export const filePurposes = {
  announcement: { maxBytes: 100 * MiB },
  bbs: { maxBytes: 100 * MiB },
  circular: { maxBytes: 100 * MiB },
  message: { maxBytes: 100 * MiB },
  file: { maxBytes: 2048 * MiB },
} as const;
export type FilePurpose = keyof typeof filePurposes;

const maxFileBytes = Math.max(...Object.values(filePurposes).map(({ maxBytes }) => maxBytes));

/** 分割送信の 1 part の大きさ */
export const uploadPartSize = 16 * MiB;
export const maxUploadParts = Math.ceil(maxFileBytes / uploadPartSize);

export const attachmentMaxCount = 10;

export const AttachmentIds = z
  .array(z.uuid())
  .max(attachmentMaxCount)
  // UUID は大文字と小文字を区別しない
  .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
    error: '同じファイルは 1 つだけ指定してください',
  });

/** 誤って開くと実行される拡張子 */
export const blockedExtensions = [
  'exe',
  'msi',
  'scr',
  'com',
  'bat',
  'cmd',
  'ps1',
  'vbs',
  'hta',
  'lnk',
] as const;

/** Windows やブラウザーが、保存のときに末尾から落とす文字 */
const DROPPED = /^[\s\p{Cf}.<>:"|?*]$/u;

/** 末尾の正規表現は長さの 2 乗の時間がかかるので、後ろから 1 文字ずつ見る */
function savedName(name: string): string {
  let end = name.length;
  while (end > 0) {
    // surrogate pair は 2 つで 1 文字
    const width = (name.codePointAt(end - 2) ?? 0) > 0xffff ? 2 : 1;
    if (!DROPPED.test(name.slice(end - width, end))) break;
    end -= width;
  }
  return name.slice(0, end);
}

export function isBlockedFileName(name: string): boolean {
  // 末尾に文字を足して、拡張子の確認を避けられないようにする
  const saved = savedName(name);
  const dot = saved.lastIndexOf('.');
  if (dot < 0) return false;
  const extension = saved.slice(dot + 1).toLowerCase();
  return (blockedExtensions as readonly string[]).includes(extension);
}

/** 正規化する前の上限。NFD や前後の空白で長くなる分の余裕を持たせる */
const MAX_RAW_NAME_LENGTH = 1000;

export const FileName = z
  .string()
  // 正規化は、結合文字が並ぶと長さの 2 乗の時間がかかるので、先に長さを確かめる
  .max(MAX_RAW_NAME_LENGTH, { abort: true })
  .trim()
  // macOS は、濁点などを分けた形(NFD)で名前を渡す
  .normalize('NFC')
  .min(1)
  .max(200, { abort: true })
  .regex(plainLine)
  // path の区切りと、directory を指す名前
  .regex(/^[^/\\]*$/)
  .refine((name) => name !== '.' && name !== '..', { error: 'この名前は使えません' })
  .refine((name) => !isBlockedFileName(name), { error: 'この種類のファイルは送信できません' });

export const StartUploadInput = z.strictObject({
  fileName: FileName,
  size: z.int().min(0).max(maxFileBytes),
});
export type StartUploadInput = z.infer<typeof StartUploadInput>;

export const StartUploadOutput = z.object({
  fileId: z.uuid(),
  partSize: z.int(),
  partCount: z.int(),
});
export type StartUploadOutput = z.infer<typeof StartUploadOutput>;

export const PartUrlsInput = z.strictObject({
  partNumbers: z.array(z.int().min(1).max(maxUploadParts)).min(1).max(10),
});
export type PartUrlsInput = z.infer<typeof PartUrlsInput>;

export const PartUrlsOutput = z.object({
  parts: z.array(z.object({ partNumber: z.int(), url: z.string() })),
});
export type PartUrlsOutput = z.infer<typeof PartUrlsOutput>;

export const FileSummary = z.object({ id: z.uuid(), name: z.string(), size: z.int() });
export type FileSummary = z.infer<typeof FileSummary>;

export const DownloadOutput = z.object({ url: z.string() });
export type DownloadOutput = z.infer<typeof DownloadOutput>;

export const fileErrorMessages = {
  upload_incomplete: 'ファイルを最後まで送信できませんでした。もう一度お試しください',
} as const satisfies Record<string, string>;
