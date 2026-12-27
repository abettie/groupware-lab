import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { isValidElement, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { rootRoute } from '../layout/root-route.tsx';
import { UiProvider } from '../ui/ui-provider.tsx';
import { setViewport, type Viewport } from './viewport.ts';

interface Options {
  path?: string;
  viewport?: Viewport;
  /** 本番と同じ DOM の位置に dialog を出す。popover は jsdom では隠れるため、既定は false */
  portals?: boolean;
}

function isRoutes(page: ReactNode | RouteObject[]): page is RouteObject[] {
  return Array.isArray(page) && !page.some((node) => isValidElement(node));
}

export function renderPage(
  page: ReactNode | RouteObject[],
  { path = '/', viewport = 'desktop', portals = false }: Options = {},
) {
  setViewport(viewport);
  const children: RouteObject[] = isRoutes(page) ? page : [{ path: '*', element: page }];
  const router = createMemoryRouter([rootRoute(children)], {
    initialEntries: [path],
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const user = userEvent.setup();
  const result = render(
    <QueryClientProvider client={client}>
      <UiProvider {...(!portals && { env: 'test' as const })}>
        <RouterProvider router={router} />
      </UiProvider>
    </QueryClientProvider>,
  );
  return { user, router, client, ...result };
}
