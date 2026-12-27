// ログイン中の人の権限。表示の出し分けだけに使い、可否は API が決める
import type { Permission } from '@groupware-lab/contract/common/permission';
import { Anchor } from '@mantine/core';
import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react';
import { Link } from 'react-router';
import { EmptyState } from '../ui/empty-state.tsx';

/** Provider がなければ、何も使えない */
const PermissionsContext = createContext<ReadonlySet<Permission>>(new Set());

export function PermissionsProvider({
  permissions,
  children,
}: {
  permissions: readonly Permission[];
  children: ReactNode;
}) {
  const held = useMemo(() => new Set(permissions), [permissions]);
  return <PermissionsContext value={held}>{children}</PermissionsContext>;
}

export function useCan(): (permission: Permission) => boolean {
  const held = useContext(PermissionsContext);
  return useCallback((permission: Permission) => held.has(permission), [held]);
}

/** 権限がなければ、中の画面を描画しない */
export function RequirePermission({
  permission,
  children,
}: {
  permission: Permission;
  children: ReactNode;
}) {
  const can = useCan();
  if (can(permission)) return children;
  return (
    <EmptyState
      message="この画面を使う権限がありません"
      action={
        <Anchor component={Link} to="/">
          ホームへ
        </Anchor>
      }
    />
  );
}
