import { useQuery } from '@tanstack/react-query';
import { SystemAccountMenu, systemMeQuery } from '../features/system/index.ts';
import { AppLayout } from '../shared/layout/app-layout.tsx';
import { SessionPending } from '../shared/layout/session-pending.tsx';
import type { MenuItem } from '../shared/layout/types.ts';

/** システム管理者を読めるまで、中の画面を描画しない */
export function SystemLayout({ menu }: { menu: readonly MenuItem[] }) {
  const { data: me, error, isFetching, refetch } = useQuery(systemMeQuery);

  if (!me) {
    return <SessionPending error={error} retrying={isFetching} onRetry={() => void refetch()} />;
  }
  return (
    <AppLayout
      // 管理者が替わったら、枠と中の画面を作り直す
      key={me.loginId}
      // system の枠はテナント名を出さない
      tenantName=""
      menu={menu}
      variant="system"
      userMenu={<SystemAccountMenu loginId={me.loginId} />}
    />
  );
}
