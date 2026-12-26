import { Container } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { identityOf, meQuery, UserMenu } from '../features/auth/index.ts';
import { ApiError } from '../shared/api/error.ts';
import { AppLayout } from '../shared/layout/app-layout.tsx';
import type { MenuItem } from '../shared/layout/types.ts';
import { ErrorNotice } from '../shared/ui/index.ts';
import { Loading } from '../shared/ui/loading.tsx';

/** ログイン中の人を読めるまで、中の画面を描画しない */
export function TenantLayout({ menu }: { menu: readonly MenuItem[] }) {
  const { data: me, error, isFetching, refetch } = useQuery(meQuery);

  if (!me) {
    // 401 は app.tsx がログイン画面に移すので、待つ表示のままにする
    const failed = error && !(error instanceof ApiError && error.code === 'unauthenticated');
    return (
      <Container component="main" size="xs" py="xl">
        {failed ? (
          <ErrorNotice error={error} retrying={isFetching} onRetry={() => void refetch()} />
        ) : (
          <Loading variant="detail" />
        )}
      </Container>
    );
  }
  return (
    <AppLayout
      // 利用者が替わったら、枠と中の画面を作り直す
      key={identityOf(me)}
      tenantName={me.tenant.name}
      menu={menu}
      userMenu={<UserMenu user={me.user} />}
    />
  );
}
