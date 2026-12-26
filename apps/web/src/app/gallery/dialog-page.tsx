import { Button, Group } from '@mantine/core';
import { useState } from 'react';
import { ApiError } from '../../shared/api/error.ts';
import { ConfirmDialog, Dialog, Page } from '../../shared/ui/index.ts';
import { SampleForm } from './sample-form.tsx';

type Opened = 'form' | 'delete' | 'deleteFailure' | null;

function wait(error?: Error): Promise<void> {
  return new Promise((resolve, reject) => {
    setTimeout(() => {
      if (error) reject(error);
      else resolve();
    }, 1000);
  });
}

export function DialogPage() {
  const [opened, setOpened] = useState<Opened>(null);
  const close = () => {
    setOpened(null);
  };

  return (
    <Page title="dialog">
      <Group>
        <Button
          onClick={() => {
            setOpened('form');
          }}
        >
          入力の dialog
        </Button>
        <Button
          color="red"
          onClick={() => {
            setOpened('delete');
          }}
        >
          削除(成功)
        </Button>
        <Button
          color="red"
          variant="outline"
          onClick={() => {
            setOpened('deleteFailure');
          }}
        >
          削除(失敗)
        </Button>
      </Group>
      <Dialog title="予定の追加" opened={opened === 'form'} onClose={close}>
        <SampleForm onSaved={close} onCancel={close} />
      </Dialog>
      <ConfirmDialog
        opened={opened === 'delete' || opened === 'deleteFailure'}
        onClose={close}
        title="予定を削除しますか"
        confirmLabel="削除する"
        tone="danger"
        successMessage="削除しました"
        onConfirm={() =>
          wait(
            opened === 'deleteFailure'
              ? new ApiError({ status: 403, code: 'forbidden', requestId: 'sample-request-id' })
              : undefined,
          )
        }
      >
        「定例の打ち合わせ」を削除します。参加者の予定からも消えます。
      </ConfirmDialog>
    </Page>
  );
}
