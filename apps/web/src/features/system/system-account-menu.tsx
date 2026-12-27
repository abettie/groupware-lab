import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { AccountMenu } from '../../shared/auth/account-menu.tsx';
import { leaveToLogin } from '../../shared/auth/leave-to-login.ts';
import { systemLogout } from './api.ts';

export function SystemAccountMenu({ loginId }: { loginId: string }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  return (
    <AccountMenu
      name={loginId}
      logout={systemLogout}
      onLoggedOut={() => leaveToLogin(navigate, client, 'system')}
      onDark
    />
  );
}
