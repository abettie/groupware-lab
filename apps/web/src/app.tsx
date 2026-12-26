import { QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { features } from './app/features.ts';
import { Home } from './app/home.tsx';
import { layoutRoutes } from './app/routes.tsx';
import { createQueryClient } from './shared/api/query-client.ts';
import { rootRoute } from './shared/layout/root-route.tsx';
import { UiProvider } from './shared/ui/ui-provider.tsx';

const routes = [rootRoute(layoutRoutes(features, <Home />))];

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
