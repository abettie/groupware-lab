import type { ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import { AppLayout } from '../shared/layout/app-layout.tsx';
import { NotFoundPage, RouteErrorPage } from '../shared/layout/error-pages.tsx';
import { PublicLayout } from '../shared/layout/public-layout.tsx';
import type { FeatureDefinition } from '../shared/layout/types.ts';
import { TenantLayout } from './tenant-layout.tsx';

/** 画面の失敗は、枠(ヘッダーとメニュー)を残して表示する */
function withErrorPage(children: RouteObject[]): RouteObject[] {
  return [{ errorElement: <RouteErrorPage />, children }];
}

/** 機能の画面を、tenant、system、public の枠に振り分ける */
export function layoutRoutes(
  features: readonly FeatureDefinition[],
  home: ReactNode,
): RouteObject[] {
  const of = (layout: NonNullable<FeatureDefinition['layout']>) => {
    const list = features.filter((feature) => (feature.layout ?? 'tenant') === layout);
    return {
      routes: list.flatMap((feature) => feature.routes),
      menu: list.flatMap((feature) => feature.menu),
    };
  };
  const tenant = of('tenant');
  const system = of('system');
  const open = of('public');

  const layouts: RouteObject[] = [
    {
      element: <TenantLayout menu={tenant.menu} />,
      children: withErrorPage([
        { index: true, element: home },
        ...tenant.routes,
        { path: '*', element: <NotFoundPage /> },
      ]),
    },
  ];
  // 中身のない枠を足すと、それ自体が `/` に一致してしまう
  if (system.routes.length > 0) {
    layouts.push({
      // system の枠はテナント名を出さない
      element: <AppLayout tenantName="" menu={system.menu} variant="system" />,
      children: withErrorPage(system.routes),
    });
  }
  if (open.routes.length > 0) {
    layouts.push({ element: <PublicLayout />, children: withErrorPage(open.routes) });
  }
  return layouts;
}
