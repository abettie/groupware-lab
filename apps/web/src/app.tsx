import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { createBrowserRouter, RouterProvider, type RouteObject } from 'react-router';
import { features } from './app/features.ts';
import { Home } from './app/home.tsx';
import { createQueryClient } from './shared/api/query-client.ts';
import { AppLayout } from './shared/layout/app-layout.tsx';
import { NotFoundPage, RouteErrorPage } from './shared/layout/error-pages.tsx';
import { rootRoute } from './shared/layout/root-route.tsx';
import { UiProvider } from './shared/ui/index.ts';

const menu = features.flatMap((feature) => feature.menu);

const routes: RouteObject[] = [
  rootRoute([
    {
      element: <AppLayout tenantName="テナント" menu={menu} />,
      children: [
        {
          // 画面の失敗は、ヘッダーとメニューを残して表示する
          errorElement: <RouteErrorPage />,
          children: [
            { index: true, element: <Home /> },
            ...features.flatMap((feature) => feature.routes),
            { path: '*', element: <NotFoundPage /> },
          ],
        },
      ],
    },
  ]),
];

export function App() {
  const [client] = useState(createQueryClient);
  const [router] = useState(() => createBrowserRouter(routes));

  return (
    <QueryClientProvider client={client}>
      <UiProvider>
        <RouterProvider router={router} />
      </UiProvider>
    </QueryClientProvider>
  );
}
