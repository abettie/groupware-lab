import { LoginInput, TenantCode } from '@groupware-lab/contract/auth';
import { Anchor, PasswordInput, Text, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { AppForm, Page, useAppForm } from '../../shared/ui/index.ts';
import { login } from './api.ts';
import { returnPath } from './return-path.ts';
import { loadTenantCode, saveTenantCode } from './tenant-code-storage.ts';

const plainInput = { autoCapitalize: 'none', spellCheck: false } as const;

function LoginForm({ urlTenantCode }: { urlTenantCode: string | null }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const state: unknown = useLocation().state;
  const [storedTenantCode] = useState(loadTenantCode);
  const form = useAppForm({
    schema: LoginInput,
    initialValues: { tenantCode: urlTenantCode ?? storedTenantCode, loginId: '', password: '' },
  });

  return (
    <AppForm
      form={form}
      submitLabel="ログイン"
      confirmLeave={false}
      onSubmit={async (values) => {
        try {
          await login(values);
        } catch (error) {
          form.setValue('password', '');
          throw error;
        }
        saveTenantCode(values.tenantCode);
        client.clear();
      }}
      onSuccess={() => {
        const from = typeof state === 'object' && state && 'from' in state ? state.from : null;
        void navigate(returnPath(from), { replace: true });
      }}
    >
      {urlTenantCode === null ? (
        <TextInput
          label="テナントコード"
          withAsterisk
          autoComplete="organization"
          {...plainInput}
          {...form.field('tenantCode')}
        />
      ) : (
        <div>
          <Text>テナントコード: {urlTenantCode}</Text>
          <Anchor
            component={Link}
            to="/login"
            state={state}
            display="inline-flex"
            mih="2.75rem"
            style={{ alignItems: 'center' }}
          >
            別のテナント
          </Anchor>
        </div>
      )}
      <TextInput
        label="ログイン ID"
        withAsterisk
        autoComplete="username"
        {...plainInput}
        {...form.field('loginId')}
      />
      <PasswordInput
        label="パスワード"
        withAsterisk
        autoComplete="current-password"
        visibilityToggleFocusable
        {...plainInput}
        {...form.field('password')}
      />
    </AppForm>
  );
}

export function LoginPage() {
  const parsed = TenantCode.safeParse(useParams().tenantCode);
  const urlTenantCode = parsed.success ? parsed.data : null;

  return (
    <Page title="ログイン">
      {/* URL が変わったら、入力を作り直す */}
      <LoginForm key={urlTenantCode ?? ''} urlTenantCode={urlTenantCode} />
      <Anchor
        component={Link}
        to="/password/forgot"
        display="inline-flex"
        mih="2.75rem"
        style={{ alignItems: 'center', alignSelf: 'flex-start' }}
      >
        パスワードを忘れた場合
      </Anchor>
    </Page>
  );
}
