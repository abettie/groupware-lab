import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { features } from './app/features.ts';
import { Home } from './app/home.tsx';
import { layoutRoutes } from './app/routes.tsx';
import { isLoginPath } from './features/auth/index.ts';
import { isSystemLoginPath } from './features/system/index.ts';
import { createQueryClient } from './shared/api/query-client.ts';
import { onUnauthenticated } from './shared/api/unauthenticated.ts';
import { leaveToLogin } from './shared/auth/leave-to-login.ts';
import { decodePathname, isSystemPath } from './shared/auth/return-path.ts';
import { rootRoute } from './shared/layout/root-route.tsx';
import { UiProvider } from './shared/ui/ui-provider.tsx';

const routes = [rootRoute(layoutRoutes(features, <Home />))];

export function App() {
  const [client] = useState(createQueryClient);
  const [router] = useState(() => createBrowserRouter(routes));

  useEffect(
    () =>
      onUnauthenticated(() => {
        const { location, navigation } = router.state;
        const { pathname, search, hash } = navigation.location ?? location;
        // 移り先は、いまの画面の側で分ける
        const path = decodePathname(pathname);
        const side = isSystemPath(path) ? 'system' : 'tenant';
        // 続けて届いた 401 で、戻り先を失わない
        if (side === 'system' ? isSystemLoginPath(path) : isLoginPath(path)) return;
        const from = `${pathname}${search}${hash}`;
        void leaveToLogin((to, options) => router.navigate(to, options), client, side, from);
      }),
    [client, router],
  );

  return (
    <QueryClientProvider client={client}>
      <UiProvider>
        <RouterProvider router={router} />
      </UiProvider>
    </QueryClientProvider>
  );
}
