import type { DownloadOutput, FileSummary } from '@groupware-lab/contract/common/file';
import { Button, Stack } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { formatFileSize } from '../upload/format-file-size.ts';
import { assignLocation } from './assign-location.ts';
import classes from './attachments.module.css';
import { ErrorNotice } from './error-notice.tsx';

export interface AttachmentListProps {
  label: string;
  files: readonly FileSummary[];
  /** 押したときに、取得の URL を取る */
  download: (fileId: string) => Promise<DownloadOutput>;
}

export function AttachmentList({ label, files, download }: AttachmentListProps) {
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<unknown>(null);
  // state の反映を待たずに、同じ tick の 2 回目を止める
  const running = useRef(new Set<string>());
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const open = async (fileId: string) => {
    if (running.current.has(fileId)) return;
    running.current.add(fileId);
    setPending(new Set(running.current));
    setError(null);
    try {
      const { url } = await download(fileId);
      // javascript: などを開かない。URL は秘密のため、error には入れない
      if (!['http:', 'https:'].includes(new URL(url).protocol)) throw new Error('invalid URL');
      if (mounted.current) assignLocation(url);
    } catch (failure) {
      setError(failure);
    }
    running.current.delete(fileId);
    setPending(new Set(running.current));
  };

  if (files.length === 0) return null;
  return (
    <Stack gap="xs">
      <ErrorNotice error={error} />
      <ul className={classes.list} aria-label={label}>
        {files.map((file) => (
          <li key={file.id}>
            <Button
              variant="default"
              classNames={{ root: classes.download, label: classes.downloadLabel }}
              loading={pending.has(file.id)}
              onClick={() => void open(file.id)}
            >
              {file.name}（{formatFileSize(file.size)}）
            </Button>
          </li>
        ))}
      </ul>
    </Stack>
  );
}
