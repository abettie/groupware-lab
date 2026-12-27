import { CreateTenantInput, tenantErrorMessages } from '@groupware-lab/contract/tenant';
import { Text, TextInput, Title } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { plainInput } from '../../shared/auth/login-fields.tsx';
import { AppForm, ConfirmDialog, useAppForm } from '../../shared/ui/index.ts';
import { createTenant, tenantsKey } from './api.ts';

interface Asked {
  values: CreateTenantInput;
  answer: (create: boolean) => void;
}

export function CreateTenantForm({ onDone }: { onDone: () => void }) {
  const client = useQueryClient();
  const form = useAppForm({
    schema: CreateTenantInput,
    initialValues: {
      code: '',
      name: '',
      initialAdmin: { displayName: '', loginId: '', email: '' },
    },
  });
  // 閉じる transition の間も中身を出すため、問いと開閉を分ける
  const [asked, setAsked] = useState<Asked | null>(null);
  const [asking, setAsking] = useState(false);
  const answer = (create: boolean) => {
    // 2 回目の答えは、Promise が無視する
    asked?.answer(create);
    setAsking(false);
  };

  return (
    <>
      <AppForm
        form={form}
        submitLabel="作成する"
        successMessage="作成を受け付けました。準備が終わると、最初の管理者に招待メールが届きます"
        errorMessages={tenantErrorMessages}
        errorFields={{ tenant_code_taken: 'code' }}
        onCancel={onDone}
        beforeSubmit={(values) =>
          new Promise((resolve) => {
            setAsked({ values, answer: resolve });
            setAsking(true);
          })
        }
        onSubmit={async (values) => {
          await createTenant(values);
          await client.invalidateQueries({ queryKey: tenantsKey });
        }}
        onSuccess={onDone}
      >
        <TextInput
          label="テナントコード"
          description="3〜32 文字の半角の英数字とハイフン。後から変えられず、停止しても再利用できません"
          withAsterisk
          autoComplete="off"
          {...plainInput}
          {...form.field('code')}
        />
        <TextInput label="テナント名" withAsterisk autoComplete="off" {...form.field('name')} />
        <Title order={3} size="h4">
          最初のテナント管理者
        </Title>
        <TextInput
          label="氏名"
          withAsterisk
          autoComplete="off"
          {...form.field('initialAdmin.displayName')}
        />
        <TextInput
          label="ログイン ID"
          description="3〜64 文字の半角の英数字と . _ -"
          withAsterisk
          autoComplete="off"
          {...plainInput}
          {...form.field('initialAdmin.loginId')}
        />
        <TextInput
          label="メールアドレス"
          description="招待メールの宛先です。誤ると画面からは直せません（だれもパスワードを設定していない間だけ、運用者が直せます）"
          type="email"
          withAsterisk
          autoComplete="off"
          {...plainInput}
          {...form.field('initialAdmin.email')}
        />
      </AppForm>
      <ConfirmDialog
        opened={asking}
        onClose={() => {
          answer(false);
        }}
        title="この内容で作成しますか"
        confirmLabel="この内容で作成する"
        onConfirm={() => {
          answer(true);
          return Promise.resolve();
        }}
      >
        {asked && (
          <>
            <Text>テナントコードは後から変えられません。メールアドレスは画面から直せません。</Text>
            <Text mt="sm" style={{ overflowWrap: 'anywhere' }}>
              テナントコード: <b>{asked.values.code}</b>
            </Text>
            <Text style={{ overflowWrap: 'anywhere' }}>
              ログイン ID: <b>{asked.values.initialAdmin.loginId}</b>
            </Text>
            <Text style={{ overflowWrap: 'anywhere' }}>
              メールアドレス: <b>{asked.values.initialAdmin.email}</b>
            </Text>
          </>
        )}
      </ConfirmDialog>
    </>
  );
}
