import type { MeOutput } from '@groupware-lab/contract/auth';
import { useQuery } from '@tanstack/react-query';
import { identityOf, meQuery, UserMenu } from '../features/auth/index.ts';
import { PermissionsProvider, useCan } from '../shared/auth/permissions.tsx';
import { AppLayout } from '../shared/layout/app-layout.tsx';
import { SessionPending } from '../shared/layout/session-pending.tsx';
import type { MenuItem } from '../shared/layout/types.ts';

/** メニューは、使える項目だけを出す。可否は API が決める */
function TenantFrame({ me, menu }: { me: MeOutput; menu: readonly MenuItem[] }) {
  const can = useCan();
  return (
    <AppLayout
      tenantName={me.tenant.name}
      menu={menu.filter(({ permission }) => permission === null || can(permission))}
      userMenu={<UserMenu user={me.user} />}
    />
  );
}

/** ログイン中の人を読めるまで、中の画面を描画しない */
export function TenantLayout({ menu }: { menu: readonly MenuItem[] }) {
  const { data: me, error, isFetching, refetch } = useQuery(meQuery);

  if (!me) {
    return <SessionPending error={error} retrying={isFetching} onRetry={() => void refetch()} />;
  }
  return (
    <PermissionsProvider permissions={me.permissions}>
      {/* 利用者が替わったら、枠と中の画面を作り直す */}
      <TenantFrame key={identityOf(me)} me={me} menu={menu} />
    </PermissionsProvider>
  );
}
