// ほかの module が schema を作る前に設定するため、最初に読み込む
import '../../shared/setup/zod.ts';
import '../../shared/ui/styles.ts';
import { QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, RouterProvider } from 'react-router';
import { createQueryClient } from '../../shared/api/query-client.ts';
import { UiProvider } from '../../shared/ui/ui-provider.tsx';
import { routes } from './routes.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('#root がありません');

const client = createQueryClient();
const router = createHashRouter(routes);

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <UiProvider>
        <RouterProvider router={router} />
      </UiProvider>
    </QueryClientProvider>
  </StrictMode>,
);
