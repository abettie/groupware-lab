import { Button, Group, Modal, Stack } from '@mantine/core';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { describeError, type ErrorDescription } from '../api/error.ts';
import { MessageNotice } from './message-notice.tsx';
import { notifySuccess } from './notify.ts';
import { report } from './report-error.ts';

export interface ConfirmDialogProps<T> {
  opened: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: 'danger' | 'normal';
  onConfirm: () => Promise<T>;
  onSuccess?: (result: T) => void;
  successMessage?: string;
  errorMessages?: Readonly<Record<string, string>>;
}

export function ConfirmDialog<T>({
  opened,
  onClose,
  title,
  children,
  confirmLabel,
  tone = 'normal',
  onConfirm,
  onSuccess,
  successMessage,
  errorMessages,
}: ConfirmDialogProps<T>) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<ErrorDescription | null>(null);
  // state の反映を待たずに、同じ tick の 2 回目を止める
  const running = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const close = () => {
    if (running.current) return;
    setFailure(null);
    onClose();
  };

  const confirm = async () => {
    // 閉じる transition の間も button は押せる
    if (running.current || !opened) return;
    running.current = true;
    setPending(true);
    setFailure(null);
    let result: T;
    try {
      result = await onConfirm();
    } catch (error) {
      running.current = false;
      setPending(false);
      setFailure(describeError(error, errorMessages));
      return;
    }
    if (successMessage) notifySuccess(successMessage);
    if (mounted.current) {
      // 操作は成功しているため、ここの例外は dialog のエラーにしない
      for (const notify of [onClose, () => onSuccess?.(result)]) {
        try {
          notify();
        } catch (error) {
          report(error);
        }
      }
    }
    // 閉じる指示を出した後で解除する
    running.current = false;
    setPending(false);
  };

  return (
    <Modal
      opened={opened}
      onClose={close}
      title={title}
      centered
      closeOnEscape={!pending}
      closeOnClickOutside={!pending}
      closeButtonProps={{ 'aria-label': '閉じる', disabled: pending }}
    >
      <Stack>
        {failure && <MessageNotice message={failure.message} requestId={failure.requestId} />}
        <div>{children}</div>
        <Group justify="flex-end">
          <Button variant="default" data-autofocus disabled={pending} onClick={close}>
            キャンセル
          </Button>
          <Button
            {...(tone === 'danger' && { color: 'red' })}
            loading={pending}
            onClick={() => void confirm()}
          >
            {confirmLabel}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
