import { QueryClientProvider } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { features } from './app/features.ts';
import { Home } from './app/home.tsx';
import { layoutRoutes } from './app/routes.tsx';
import { isLoginPath, leaveToLogin } from './features/auth/index.ts';
import { createQueryClient } from './shared/api/query-client.ts';
import { onUnauthenticated } from './shared/api/unauthenticated.ts';
import { rootRoute } from './shared/layout/root-route.tsx';
import { UiProvider } from './shared/ui/ui-provider.tsx';

const routes = [rootRoute(layoutRoutes(features, <Home />))];

export function App() {
  const [client] = useState(createQueryClient);
  const [router] = useState(() => createBrowserRouter(routes));

  useEffect(() => {
    // 同時に複数の 401 が来ても、移るのは 1 回にする
    let leaving = false;
    return onUnauthenticated(() => {
      const { location, navigation } = router.state;
      const { pathname, search, hash } = navigation.location ?? location;
      if (leaving || isLoginPath(pathname)) return;
      leaving = true;
      const from = `${pathname}${search}${hash}`;
      void leaveToLogin((to, options) => router.navigate(to, options), client, from).finally(() => {
        leaving = false;
      });
    });
  }, [client, router]);

  return (
    <QueryClientProvider client={client}>
      <UiProvider>
        <RouterProvider router={router} />
      </UiProvider>
    </QueryClientProvider>
  );
}
