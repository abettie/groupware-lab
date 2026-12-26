import { Button, Group, Modal, Stack } from '@mantine/core';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { describeError, type ErrorDescription } from '../api/error.ts';
import { ErrorNotice } from './error-notice.tsx';
import { notifySuccess } from './notify.ts';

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
    if (running.current) return;
    running.current = true;
    setPending(true);
    setFailure(null);
    let result: T;
    try {
      result = await onConfirm();
    } catch (error) {
      setFailure(describeError(error, errorMessages));
      return;
    } finally {
      running.current = false;
      setPending(false);
    }
    if (successMessage) notifySuccess(successMessage);
    if (!mounted.current) return;
    onClose();
    onSuccess?.(result);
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
        {failure && <ErrorNotice message={failure.message} requestId={failure.requestId} />}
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
