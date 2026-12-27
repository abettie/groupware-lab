import type { MeOutput } from '@groupware-lab/contract/auth';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { AccountMenu } from '../../shared/auth/account-menu.tsx';
import { leaveToLogin } from '../../shared/auth/leave-to-login.ts';
import { logout } from './api.ts';

export function UserMenu({ user }: { user: MeOutput['user'] }) {
  const navigate = useNavigate();
  const client = useQueryClient();
  return (
    <AccountMenu
      name={user.displayName}
      loginId={user.loginId}
      logout={logout}
      onLoggedOut={() => leaveToLogin(navigate, client, 'tenant')}
    />
  );
}
