import {
  attachmentMaxCount,
  FileName,
  filePurposes,
  type FilePurpose,
  type FileSummary,
} from '@groupware-lab/contract/common/file';
import { fieldErrorMessage } from '@groupware-lab/contract/common/field-error';
import {
  Alert,
  Button,
  FileButton,
  Group,
  Input,
  Progress,
  Stack,
  Text,
  VisuallyHidden,
} from '@mantine/core';
import { useId, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { discardUpload } from '../upload/api.ts';
import { formatFileSize } from '../upload/format-file-size.ts';
import type { UploadFile } from '../upload/uploader.ts';
import classes from './attachments.module.css';
import { useFormEvents, useFormPending, useSubmitBlock } from './submit-block.ts';
import { useIsMobile } from './use-is-mobile.ts';
import { useUploadQueue, type UploadFailure, type UploadItem } from './use-upload-queue.ts';

type Ids = readonly string[] | null | undefined;

export interface AttachmentsFieldProps {
  label: string;
  /** 上限の大きさが決まる */
  purpose: FilePurpose;
  upload: UploadFile;
  /** 編集の画面で、すでにある添付 */
  initialFiles?: readonly FileSummary[];
  maxCount?: number;
  /** 以下は form.field() が渡す */
  value?: Ids;
  /** 同時に完了しても失わないように、直前の値からの変更を渡す */
  onChange?: (change: (current: Ids) => string[]) => void;
  error?: ReactNode;
  withAsterisk?: boolean;
  'data-path'?: string;
}

interface Rejection {
  key: number;
  name: string;
  reason: string;
}

interface Row {
  key: string;
  name: string;
  size: number | null;
  status: UploadItem['status'] | 'attached';
  sent: number;
  failure: UploadFailure | null;
  fileId: string | null;
  itemKey: number | null;
}

const statusText = {
  attached: '添付済み',
  waiting: '待っています',
  uploading: '送信中',
  done: '送信しました',
  failed: '送信できませんでした',
} as const;

const percent = ({ sent, size }: Row) => (size ? Math.floor((sent * 100) / size) : 0);

function rejectionOf(file: File, maxBytes: number): string | null {
  const name = FileName.safeParse(file.name, { reportInput: true });
  const issue = name.error?.issues[0];
  if (issue) return fieldErrorMessage(issue);
  if (file.size > maxBytes) return `1 ファイルは ${formatFileSize(maxBytes)} までです`;
  return null;
}

function FileRow({
  row,
  disabled,
  onRetry,
  onRemove,
}: {
  row: Row;
  disabled: boolean;
  onRetry: () => void;
  onRemove: () => void;
}) {
  const sending = row.status === 'waiting' || row.status === 'uploading';
  const action = sending ? '取り消し' : '外す';
  return (
    <li className={classes.row}>
      <div className={classes.info}>
        <Text className={classes.name}>
          <bdi>{row.name}</bdi>
        </Text>
        <Text size="sm" c="dimmed">
          {row.size !== null && `${formatFileSize(row.size)}・`}
          {statusText[row.status]}
          {row.status === 'uploading' && ` ${String(percent(row))}%`}
        </Text>
        {sending && (
          <Progress.Root mt={4}>
            <Progress.Section value={percent(row)} aria-label={`${row.name} の送信の進み具合`} />
          </Progress.Root>
        )}
        {row.failure && (
          <Text size="sm" c="var(--mantine-color-error)">
            {row.failure.message}
            {row.failure.requestId && `（お問い合わせ番号: ${row.failure.requestId}）`}
          </Text>
        )}
      </div>
      <Group gap="xs" justify="flex-end">
        {row.status === 'failed' && (
          <Button
            variant="default"
            disabled={disabled}
            aria-label={`もう一度（${row.name}）`}
            onClick={onRetry}
          >
            もう一度
          </Button>
        )}
        {/* 状態が変わっても同じ button にして、focus を失わない */}
        <Button
          variant="default"
          disabled={disabled}
          aria-label={`${action}（${row.name}）`}
          onClick={onRemove}
        >
          {action}
        </Button>
      </Group>
    </li>
  );
}

export function AttachmentsField({
  label,
  purpose,
  upload,
  initialFiles = [],
  maxCount = attachmentMaxCount,
  value,
  onChange,
  error,
  withAsterisk = false,
  'data-path': dataPath,
}: AttachmentsFieldProps) {
  const id = useId();
  const isMobile = useIsMobile();
  const pending = useFormPending();
  const ids = value ?? [];
  const { maxBytes } = filePurposes[purpose];
  const [rejections, setRejections] = useState<readonly Rejection[]>([]);
  const [notices, setNotices] = useState<readonly { key: number; text: string }[]>([]);
  const [dragging, setDragging] = useState(false);
  const noticeKey = useRef(0);
  const addButton = useRef<HTMLButtonElement>(null);
  const resetInput = useRef<() => void>(null);

  const announce = (text: string) => {
    noticeKey.current += 1;
    const notice = { key: noticeKey.current, text };
    // 同時に完了した分も読み上げられるように、追加していく
    setNotices((current) => [...current.slice(-4), notice]);
  };

  const queue = useUploadQueue({
    upload,
    onDone: (fileId, item, items) => {
      // 完了の順ではなく、選んだ順に並べる
      const order = new Map(items.map((other) => [other.fileId, other.key]));
      onChange?.((current) => {
        const all = [...(current ?? []), fileId];
        const added = all.filter((other) => order.has(other));
        added.sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
        return [...all.filter((other) => !order.has(other)), ...added];
      });
      announce(`${item.file.name} を送信しました`);
    },
    onFailed: (item) => {
      announce(`${item.file.name} を送信できませんでした`);
    },
  });

  // 保存で添付されたものは、取り消しを送らない
  const savedIds = useRef(new Set<string>());
  useFormEvents((event) => {
    if (event === 'saved') {
      for (const { fileId } of queue.items) if (fileId !== null) savedIds.current.add(fileId);
      return;
    }
    for (const { fileId } of queue.clear()) {
      // 保存している間の reset では、添付の途中かもしれないので、サーバーの掃除に任せる
      if (fileId !== null && !pending && !savedIds.current.has(fileId)) discardUpload(fileId);
    }
    setRejections([]);
    setNotices([]);
  });

  const newItems = queue.items.filter((item) => item.fileId === null || ids.includes(item.fileId));
  const newIds = new Set(queue.items.map((item) => item.fileId));
  const rows: Row[] = [
    ...ids
      .filter((fileId) => !newIds.has(fileId))
      .map((fileId): Row => {
        const file = initialFiles.find((other) => other.id === fileId);
        return {
          key: fileId,
          name: file?.name ?? '添付ファイル',
          size: file?.size ?? null,
          status: 'attached',
          sent: 0,
          failure: null,
          fileId,
          itemKey: null,
        };
      }),
    ...newItems.map((item): Row => ({
      key: `new-${String(item.key)}`,
      name: item.file.name,
      size: item.file.size,
      status: item.status,
      sent: item.sent,
      failure: item.failure,
      fileId: item.fileId,
      itemKey: item.key,
    })),
  ];

  const sending = rows.some((row) => row.status === 'waiting' || row.status === 'uploading');
  const failed = rows.some((row) => row.status === 'failed');
  useSubmitBlock(
    sending
      ? 'ファイルの送信が終わってから、もう一度お試しください'
      : failed
        ? '送信できなかったファイルを、もう一度送信するか外してください'
        : null,
    { unsaved: sending },
  );

  const add = (files: readonly File[]) => {
    resetInput.current?.();
    if (pending) return;
    const accepted: File[] = [];
    const rejected: Rejection[] = [];
    for (const file of files) {
      const reason =
        rejectionOf(file, maxBytes) ??
        (rows.length + accepted.length >= maxCount
          ? `添付できるのは ${String(maxCount)} 件までです`
          : null);
      if (reason === null) accepted.push(file);
      else {
        noticeKey.current += 1;
        rejected.push({ key: noticeKey.current, name: file.name, reason });
      }
    }
    setRejections(rejected);
    if (accepted.length > 0) queue.add(accepted);
  };

  const remove = (row: Row) => {
    const { itemKey } = row;
    // row は描画した時点の内容で、その後に完了していることがある
    const fileId = (itemKey === null ? null : queue.remove(itemKey)?.fileId) ?? row.fileId;
    if (fileId !== null) {
      onChange?.((current) => (current ?? []).filter((other) => other !== fileId));
      // すでにある添付は、保存するまで消さない
      if (itemKey !== null) discardUpload(fileId);
    }
    // 押した button は消えるため、focus を移す
    addButton.current?.focus();
  };

  // ファイル以外(文字の選択など)の drag は、ブラウザーの動きのままにする
  const onDrag = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    // 受け付けないと、ブラウザーがファイルを開いて画面が移る
    event.preventDefault();
    setDragging(event.type !== 'drop');
    if (event.type === 'drop') add([...event.dataTransfer.files]);
  };

  return (
    <Input.Wrapper
      id={id}
      label={label}
      labelElement="div"
      withAsterisk={withAsterisk}
      error={error}
      description={`1 ファイル ${formatFileSize(maxBytes)} まで、${String(maxCount)} 件まで`}
      inputWrapperOrder={['label', 'description', 'input', 'error']}
    >
      <Stack gap="xs" mt={4} role="group" aria-labelledby={`${id}-label`}>
        <div
          className={classes.drop}
          data-dragging={dragging || undefined}
          onDragEnter={onDrag}
          onDragOver={onDrag}
          onDragLeave={(event) => {
            const next = event.relatedTarget;
            if (!(next instanceof Node) || !event.currentTarget.contains(next)) setDragging(false);
          }}
          onDrop={onDrag}
        >
          <FileButton multiple onChange={add} resetRef={resetInput}>
            {(props) => (
              <Button
                {...props}
                ref={addButton}
                variant="default"
                disabled={pending}
                data-path={dataPath}
                aria-describedby={error ? `${id}-error` : `${id}-description`}
              >
                ファイルを選ぶ
              </Button>
            )}
          </FileButton>
          {!isMobile && (
            <Text size="sm" c="dimmed">
              ここにドラッグ＆ドロップもできます
            </Text>
          )}
        </div>
        {rejections.length > 0 && (
          <Alert color="red" role="alert">
            {rejections.map((rejection) => (
              <Text key={rejection.key} className={classes.name}>
                {/* 右から左に書く文字が、まわりの文の並びを変えないようにする */}
                <bdi>{rejection.name}</bdi>: {rejection.reason}
              </Text>
            ))}
          </Alert>
        )}
        {rows.length > 0 && (
          <ul className={classes.list} aria-label={`${label}のファイル`}>
            {rows.map((row) => (
              <FileRow
                key={row.key}
                row={row}
                disabled={pending}
                onRetry={() => {
                  if (row.itemKey !== null) queue.retry(row.itemKey);
                  addButton.current?.focus();
                }}
                onRemove={() => {
                  remove(row);
                }}
              />
            ))}
          </ul>
        )}
        <VisuallyHidden role="log" aria-live="polite">
          {notices.map((notice) => (
            <div key={notice.key}>{notice.text}</div>
          ))}
        </VisuallyHidden>
      </Stack>
    </Input.Wrapper>
  );
}
