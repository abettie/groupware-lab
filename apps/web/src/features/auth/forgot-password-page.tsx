import { RequestPasswordResetInput } from '@groupware-lab/contract/password';
import { Anchor, Text, TextInput } from '@mantine/core';
import { useState } from 'react';
import { Link } from 'react-router';
import { AppForm, Page, useAppForm } from '../../shared/ui/index.ts';
import { requestPasswordReset } from './api.ts';
import { loadTenantCode } from './tenant-code-storage.ts';

const plainInput = { autoCapitalize: 'none', spellCheck: false } as const;

function ForgotPasswordForm({ onSent }: { onSent: () => void }) {
  const [storedTenantCode] = useState(loadTenantCode);
  const form = useAppForm({
    schema: RequestPasswordResetInput,
    initialValues: { tenantCode: storedTenantCode, loginId: '' },
  });

  return (
    <AppForm
      form={form}
      submitLabel="メールを送る"
      confirmLeave={false}
      onSubmit={requestPasswordReset}
      onSuccess={onSent}
    >
      <TextInput
        label="テナントコード"
        withAsterisk
        autoComplete="organization"
        {...plainInput}
        {...form.field('tenantCode')}
      />
      <TextInput
        label="ログイン ID"
        withAsterisk
        autoComplete="username"
        {...plainInput}
        {...form.field('loginId')}
      />
    </AppForm>
  );
}

export function ForgotPasswordPage() {
  const [sent, setSent] = useState(false);

  return (
    <Page title="パスワードの再設定">
      {sent ? (
        // 該当者の有無は、API も返さない
        <Text role="status">
          登録があれば、メールを送りました。届かない場合はテナント管理者に連絡してください。
        </Text>
      ) : (
        <ForgotPasswordForm
          onSent={() => {
            setSent(true);
          }}
        />
      )}
      <Anchor
        component={Link}
        to="/login"
        display="inline-flex"
        mih="2.75rem"
        style={{ alignItems: 'center', alignSelf: 'flex-start' }}
      >
        ログイン画面へ
      </Anchor>
    </Page>
  );
}
