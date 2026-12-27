import { passwordErrorMessages } from '@groupware-lab/contract/password';
import { SetSystemPasswordInput } from '@groupware-lab/contract/system-auth';
import { Text } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { clearCache } from '../../shared/api/query-client.ts';
import { newPasswordProps, PasswordField } from '../../shared/auth/password-field.tsx';
import { useLinkHash } from '../../shared/auth/use-link-hash.ts';
import { AppForm, notifySuccess, Page, useAppForm } from '../../shared/ui/index.ts';
import { setSystemPassword } from './api.ts';
import { SystemBanner } from './system-banner.tsx';

const formSchema = SetSystemPasswordInput.pick({ newPassword: true });

// 再設定の申請の画面はないので、運用者に頼む
const errorMessages = {
  ...passwordErrorMessages,
  password_link_invalid:
    'このリンクは使えません。期限が切れたか、すでに使われています。運用者にメールの再送を依頼してください',
};

function SetPasswordForm({ token }: { token: string }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const form = useAppForm({ schema: formSchema, initialValues: { newPassword: '' } });

  return (
    <AppForm
      form={form}
      submitLabel="パスワードを設定"
      confirmLeave={false}
      errorMessages={errorMessages}
      onSubmit={({ newPassword }) => setSystemPassword({ token, newPassword })}
      onSuccess={() => {
        clearCache(client, 'system');
        notifySuccess('パスワードを設定しました。ログインしてください');
        void navigate('/system/login', { replace: true });
      }}
    >
      <PasswordField {...newPasswordProps} {...form.field('newPassword')} />
    </AppForm>
  );
}

export function SystemSetPasswordPage() {
  const hash = useLinkHash();
  const token = SetSystemPasswordInput.shape.token.safeParse(
    new URLSearchParams(hash.slice(1)).get('token'),
  ).data;

  return (
    <>
      <SystemBanner />
      <Page title="システム管理者のパスワードの設定">
        {token ? (
          <SetPasswordForm key={token} token={token} />
        ) : (
          <Text>
            メールのリンクを開き直してください。リンクが使えない場合は、運用者にメールの再送を依頼してください。
          </Text>
        )}
      </Page>
    </>
  );
}
