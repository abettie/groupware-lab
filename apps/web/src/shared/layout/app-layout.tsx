import { Anchor, Burger, Drawer, Text } from '@mantine/core';
import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, Outlet, ScrollRestoration, useLocation } from 'react-router';
import { useIsMobile } from '../ui/index.ts';
import classes from './app-layout.module.css';
import { Menu } from './menu.tsx';
import type { MenuItem } from './types.ts';

export interface AppLayoutProps {
  tenantName: string;
  menu: readonly MenuItem[];
  notifications?: ReactNode;
  userMenu?: ReactNode;
  variant?: 'tenant' | 'system';
}

const MAIN_ID = 'main-content';

export function AppLayout({
  tenantName,
  menu,
  notifications,
  userMenu,
  variant = 'tenant',
}: AppLayoutProps) {
  const isMobile = useIsMobile();
  const { pathname } = useLocation();
  const [drawer, setDrawer] = useState({ opened: false, returnFocus: true });
  const main = useRef<HTMLElement>(null);
  const previousPath = useRef(pathname);

  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    main.current?.focus({ preventScroll: true });
  }, [pathname]);

  const skip = (event: MouseEvent) => {
    // hash を使う router では、hash の変更が画面の移動になる
    event.preventDefault();
    main.current?.focus();
  };

  return (
    <div className={classes.layout}>
      <a href={`#${MAIN_ID}`} className={classes.skip} onClick={skip}>
        本文へ移動
      </a>
      <header className={classes.header} data-variant={variant}>
        {isMobile && (
          <Burger
            opened={drawer.opened}
            aria-label="メニューを開く"
            aria-expanded={drawer.opened}
            color="currentColor"
            size="sm"
            className={classes.burger}
            onClick={() => {
              setDrawer({ opened: true, returnFocus: true });
            }}
          />
        )}
        <Anchor
          component={Link}
          to={variant === 'system' ? '/system/tenants' : '/'}
          className={classes.logo}
        >
          groupware-lab
        </Anchor>
        <Text className={classes.tenant} truncate title={tenantName}>
          {variant === 'system' ? 'システム管理' : tenantName}
        </Text>
        {notifications}
        {userMenu}
      </header>
      <div className={classes.body}>
        {!isMobile && (
          <div className={classes.side}>
            <div className={classes.sideMenu}>
              <Menu items={menu} />
            </div>
          </div>
        )}
        <main id={MAIN_ID} ref={main} tabIndex={-1} className={classes.main}>
          <Outlet />
        </main>
      </div>
      {isMobile && (
        <Drawer
          opened={drawer.opened}
          // 移動したときは main に focus するため、ボタンに戻さない
          returnFocus={drawer.returnFocus}
          onClose={() => {
            setDrawer({ opened: false, returnFocus: true });
          }}
          title="メニュー"
          size="17rem"
        >
          <Menu
            items={menu}
            onSelect={(to) => {
              setDrawer({ opened: false, returnFocus: to === pathname });
            }}
          />
        </Drawer>
      )}
      <ScrollRestoration />
    </div>
  );
}
