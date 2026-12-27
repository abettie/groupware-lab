import { TenantCode } from '@groupware-lab/contract/auth';
import { passwordErrorMessages, SetPasswordInput } from '@groupware-lab/contract/password';
import { Anchor, Text } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { clearCache } from '../../shared/api/query-client.ts';
import { newPasswordProps, PasswordField } from '../../shared/auth/password-field.tsx';
import { useLinkHash } from '../../shared/auth/use-link-hash.ts';
import { AppForm, notifySuccess, Page, useAppForm } from '../../shared/ui/index.ts';
import { setPassword } from './api.ts';

const linkSchema = SetPasswordInput.pick({ tenantCode: true, token: true });
const formSchema = SetPasswordInput.pick({ newPassword: true });

type PasswordLink = Pick<SetPasswordInput, 'tenantCode' | 'token'>;

function parseLink(hash: string): PasswordLink | null {
  const params = new URLSearchParams(hash.slice(1));
  const parsed = linkSchema.safeParse({
    tenantCode: TenantCode.safeParse(params.get('tenant')).data,
    token: params.get('token'),
  });
  return parsed.success ? parsed.data : null;
}

function SetPasswordForm({ link }: { link: PasswordLink }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const form = useAppForm({ schema: formSchema, initialValues: { newPassword: '' } });

  return (
    <AppForm
      form={form}
      submitLabel="パスワードを設定"
      confirmLeave={false}
      errorMessages={passwordErrorMessages}
      onSubmit={({ newPassword }) => setPassword({ ...link, newPassword })}
      onSuccess={() => {
        clearCache(client, 'tenant');
        notifySuccess('パスワードを設定しました。ログインしてください');
        void navigate(`/login/${link.tenantCode}`, { replace: true });
      }}
    >
      <PasswordField {...newPasswordProps} {...form.field('newPassword')} />
    </AppForm>
  );
}

export function SetPasswordPage() {
  const received = useLinkHash();
  const link = parseLink(received);

  return (
    <Page title="パスワードの設定">
      {link ? (
        <SetPasswordForm key={link.token} link={link} />
      ) : (
        <Text>メールのリンクを開き直すか、もう一度申請してください。</Text>
      )}
      <Anchor
        component={Link}
        to="/password/forgot"
        display="inline-flex"
        mih="2.75rem"
        style={{ alignItems: 'center', alignSelf: 'flex-start' }}
      >
        再設定を申請する
      </Anchor>
    </Page>
  );
}
