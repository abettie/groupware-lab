import type { TenantOutput } from '@groupware-lab/contract/tenant';
import { List, Text } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { ConfirmDialog } from '../../shared/ui/index.ts';
import { changeTenantStatus, tenantsKey } from './api.ts';

export interface StatusChange {
  tenant: TenantOutput;
  operation: 'suspend' | 'resume';
}

const texts = {
  suspend: {
    title: 'テナントを停止しますか',
    confirmLabel: '停止する',
    successMessage: 'テナントを停止しました',
    effects: [
      'このテナントの利用者は、ログイン中の人も含めて、使えなくなります。',
      'データは消さずに残ります。',
      '「再開」で、元に戻せます。',
    ],
  },
  resume: {
    title: 'テナントを再開しますか',
    confirmLabel: '再開する',
    successMessage: 'テナントを再開しました',
    effects: [
      'このテナントの利用者が、また使えるようになります。',
      '停止する前のデータを、そのまま使えます。',
    ],
  },
};

// 一覧は読み直すので、閉じて開き直せば最新の状態で操作できる
const errorMessages = {
  version_conflict: 'ほかの人が先に変更しました。閉じて、一覧の状態を確認してください',
  invalid_state: '現在の状態では、この操作はできません。閉じて、一覧の状態を確認してください',
};

export function TenantStatusDialog({
  tenant,
  operation,
  opened,
  onClose,
}: StatusChange & { opened: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const { title, confirmLabel, successMessage, effects } = texts[operation];

  return (
    <ConfirmDialog
      opened={opened}
      onClose={onClose}
      title={title}
      confirmLabel={confirmLabel}
      tone={operation === 'suspend' ? 'danger' : 'normal'}
      successMessage={successMessage}
      errorMessages={errorMessages}
      onConfirm={async () => {
        try {
          await changeTenantStatus(tenant, operation);
        } finally {
          // 失敗の場合も、ほかの人の変更を反映する
          await client.invalidateQueries({ queryKey: tenantsKey });
        }
      }}
    >
      <Text style={{ overflowWrap: 'anywhere' }}>
        「{tenant.name}」（{tenant.code}）
      </Text>
      <List mt="xs">
        {effects.map((effect) => (
          <List.Item key={effect}>{effect}</List.Item>
        ))}
      </List>
    </ConfirmDialog>
  );
}
