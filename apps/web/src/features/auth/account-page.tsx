import { ChangePasswordInput, passwordErrorMessages } from '@groupware-lab/contract/password';
import { Title } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { AppForm, Page, useAppForm } from '../../shared/ui/index.ts';
import { changePassword, meQuery } from './api.ts';
import { newPasswordProps, PasswordField } from '../../shared/auth/password-field.tsx';

function ChangePasswordForm({ loginId }: { loginId: string }) {
  const form = useAppForm({
    schema: ChangePasswordInput,
    initialValues: { currentPassword: '', newPassword: '' },
  });

  return (
    <AppForm
      form={form}
      submitLabel="パスワードを変更"
      successMessage="パスワードを変更しました"
      errorMessages={passwordErrorMessages}
      onSubmit={changePassword}
      onSuccess={() => {
        form.reset();
      }}
    >
      {/* password manager が、どの利用者の値かを分かるようにする */}
      <input type="text" autoComplete="username" value={loginId} readOnly hidden />
      <PasswordField
        label="現在のパスワード"
        autoComplete="current-password"
        {...form.field('currentPassword')}
      />
      <PasswordField {...newPasswordProps} {...form.field('newPassword')} />
    </AppForm>
  );
}

export function AccountPage() {
  // tenant の枠が読んだ後に描画される
  const { data: me } = useQuery(meQuery);

  return (
    <Page title="自分の設定">
      <Title order={2} size="h3">
        パスワードの変更
      </Title>
      {me && <ChangePasswordForm loginId={me.user.loginId} />}
    </Page>
  );
}
