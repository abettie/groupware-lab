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

export function isBlockedFileName(name: string): boolean {
  // Windows やブラウザーが保存のときに落とす末尾の文字で、拡張子の確認を避けられないようにする
  const saved = name.replace(/[\s\p{Cf}.<>:"|?*]+$/u, '');
  const dot = saved.lastIndexOf('.');
  if (dot < 0) return false;
  const extension = saved.slice(dot + 1).toLowerCase();
  return (blockedExtensions as readonly string[]).includes(extension);
}

export const FileName = z
  .string()
  .trim()
  // macOS は、濁点などを分けた形(NFD)で名前を渡す
  .normalize('NFC')
  .min(1)
  .max(200)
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
