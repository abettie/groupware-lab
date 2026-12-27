import {
  FileSummary,
  PartUrlsOutput,
  type PartUrlsInput,
} from '@groupware-lab/contract/common/file';
import { toApiError } from '../api/error.ts';

const base = (fileId: string) => `/api/uploads/${encodeURIComponent(fileId)}`;
const jsonHeaders = { 'Content-Type': 'application/json' };

export async function fetchPartUrls(
  fileId: string,
  input: PartUrlsInput,
  signal: AbortSignal,
): Promise<PartUrlsOutput> {
  const res = await fetch(`${base(fileId)}/parts`, {
    method: 'POST',
    headers: jsonHeaders,
    body: JSON.stringify(input),
    signal,
  });
  if (!res.ok) throw await toApiError(res);
  return PartUrlsOutput.parse(await res.json());
}

export async function completeUpload(fileId: string, signal: AbortSignal): Promise<FileSummary> {
  const res = await fetch(`${base(fileId)}/complete`, {
    method: 'POST',
    headers: jsonHeaders,
    signal,
  });
  if (!res.ok) throw await toApiError(res);
  return FileSummary.parse(await res.json());
}

export async function deleteUpload(fileId: string): Promise<void> {
  const res = await fetch(base(fileId), { method: 'DELETE', headers: jsonHeaders });
  if (!res.ok) throw await toApiError(res);
}

/** 取り消しの失敗は無視する。残った分はサーバーが 24 時間後に掃除する */
export function discardUpload(fileId: string): void {
  void deleteUpload(fileId).catch(() => undefined);
}
