import type { ReactNode } from 'react';
import type { RouteObject } from 'react-router';
import { AppLayout } from '../shared/layout/app-layout.tsx';
import { NotFoundPage, RouteErrorPage } from '../shared/layout/error-pages.tsx';
import { PublicLayout } from '../shared/layout/public-layout.tsx';
import type { FeatureDefinition } from '../shared/layout/types.ts';

// テナント名を取得できるようになるまでの仮の名前
const TENANT_NAME = 'テナント';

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
      element: <AppLayout tenantName={TENANT_NAME} menu={tenant.menu} />,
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
      element: <AppLayout tenantName={TENANT_NAME} menu={system.menu} variant="system" />,
      children: withErrorPage(system.routes),
    });
  }
  if (open.routes.length > 0) {
    layouts.push({ element: <PublicLayout />, children: withErrorPage(open.routes) });
  }
  return layouts;
}
