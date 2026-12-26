import type { RouteObject } from 'react-router';
import { Loading } from '../ui/loading.tsx';
import { UnsavedChangesGuard } from '../ui/unsaved-changes-guard.tsx';
import { RouteErrorPage } from './error-pages.tsx';

/** router の一番外の route。画面はすべてこの下に置く */
export function rootRoute(children: RouteObject[]): RouteObject {
  return {
    element: <UnsavedChangesGuard />,
    errorElement: <RouteErrorPage />,
    // lazy の route を最初に開いたとき、読み込みが終わるまで表示する
    hydrateFallbackElement: <Loading variant="detail" />,
    children,
  };
}
