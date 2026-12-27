import { formatDate, toJstDate } from '@groupware-lab/contract/common/datetime';
import type { TenantOutput } from '@groupware-lab/contract/tenant';
import { Alert, Badge, Button, Stack } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { DataList, Dialog, Page, QueryContent } from '../../shared/ui/index.ts';
import { awaitsProvisioning, tenantsQuery } from './api.ts';
import { CreateTenantForm } from './create-tenant-form.tsx';
import { TenantStatusDialog, type StatusChange } from './tenant-status-dialog.tsx';

const statuses = {
  provisioning: { label: '作成待ち', color: 'yellow' },
  active: { label: '利用中', color: 'green' },
  suspended: { label: '停止中', color: 'red' },
} as const satisfies Record<TenantOutput['status'], { label: string; color: string }>;

export function TenantListPage() {
  const query = useQuery(tenantsQuery);
  const [creating, setCreating] = useState(false);
  // 閉じる transition の間も中身を出すため、対象と開閉を分ける
  const [change, setChange] = useState<StatusChange | null>(null);
  const [changing, setChanging] = useState(false);
  const closeCreate = () => {
    setCreating(false);
  };

  const action = (tenant: TenantOutput) => {
    // 作成待ちは、停止も再開もできない
    if (tenant.status === 'provisioning') return null;
    const operation = tenant.status === 'active' ? 'suspend' : 'resume';
    const label = operation === 'suspend' ? '停止' : '再開';
    return (
      <Button
        variant="default"
        aria-label={`「${tenant.name}」を${label}`}
        onClick={() => {
          setChange({ tenant, operation });
          setChanging(true);
        }}
      >
        {label}
      </Button>
    );
  };

  return (
    <Page
      title="テナント管理"
      actions={
        <Button
          onClick={() => {
            setCreating(true);
          }}
        >
          テナントを作成
        </Button>
      }
    >
      <QueryContent
        query={query}
        empty={{
          when: (data) => data.items.length === 0,
          message: 'テナントはまだありません。「テナントを作成」から始められます',
        }}
      >
        {({ items }) => (
          <Stack>
            {items.some((tenant) => tenant.status === 'provisioning') && (
              <Alert color="yellow" role="status">
                {awaitsProvisioning(items, Math.max(query.dataUpdatedAt, query.errorUpdatedAt))
                  ? '作成待ちのテナントがあります。準備が終わると利用中になり、最初の管理者に招待メールが届きます。この一覧は自動で更新されます。'
                  : '作成待ちのテナントの準備に、時間がかかっています。画面を再読み込みすると、最新の状態になります。'}
              </Alert>
            )}
            <DataList
              label="テナントの一覧"
              items={items}
              getKey={(tenant) => tenant.id}
              title={{ header: '名前', cell: (tenant) => tenant.name }}
              columns={[
                { key: 'code', header: 'コード', cell: (tenant) => tenant.code },
                {
                  key: 'status',
                  header: '状態',
                  cell: (tenant) => (
                    <Badge variant="light" color={statuses[tenant.status].color} c="dark.9">
                      {statuses[tenant.status].label}
                    </Badge>
                  ),
                },
                {
                  key: 'createdAt',
                  header: '作成日',
                  cell: (tenant) => formatDate(toJstDate(tenant.createdAt)),
                },
              ]}
              rowActions={action}
            />
          </Stack>
        )}
      </QueryContent>
      <Dialog title="テナントの作成" opened={creating} onClose={closeCreate}>
        <CreateTenantForm onDone={closeCreate} />
      </Dialog>
      {change && (
        <TenantStatusDialog
          {...change}
          opened={changing}
          onClose={() => {
            setChanging(false);
          }}
        />
      )}
    </Page>
  );
}
