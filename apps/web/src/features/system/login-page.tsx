import { SystemLoginInput } from '@groupware-lab/contract/system-auth';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router';
import { clearCache } from '../../shared/api/query-client.ts';
import { LoginFields } from '../../shared/auth/login-fields.tsx';
import { AppForm, Page, useAppForm } from '../../shared/ui/index.ts';
import { systemLogin } from './api.ts';
import { systemReturnPath } from './return-path.ts';
import { SystemBanner } from './system-banner.tsx';

export function SystemLoginPage() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const state: unknown = useLocation().state;
  const form = useAppForm({
    schema: SystemLoginInput,
    initialValues: { loginId: '', password: '' },
  });

  return (
    <>
      <SystemBanner />
      <Page title="システム管理者のログイン">
        <AppForm
          form={form}
          submitLabel="ログイン"
          confirmLeave={false}
          onSubmit={async (values) => {
            try {
              await systemLogin(values);
            } catch (error) {
              form.setValue('password', '');
              throw error;
            }
            clearCache(client, 'system');
          }}
          onSuccess={() => {
            const from = typeof state === 'object' && state && 'from' in state ? state.from : null;
            void navigate(systemReturnPath(from), { replace: true });
          }}
        >
          <LoginFields loginId={form.field('loginId')} password={form.field('password')} />
        </AppForm>
      </Page>
    </>
  );
}
