import type { QueryClient } from '@tanstack/react-query';
import type { NavigateOptions } from 'react-router';
import { clearCache, type Side } from '../api/query-client.ts';
import { clearNotifications, forceLeaveState, type AppPath } from '../ui/index.ts';

const loginPaths = { tenant: '/login', system: '/system/login' } satisfies Record<Side, AppPath>;

/** ログアウトしたときと、session が切れたときの移動。from は戻り先 */
export async function leaveToLogin(
  navigate: (to: string, options: NavigateOptions) => void | Promise<void>,
  client: QueryClient,
  side: Side,
  from?: string,
): Promise<void> {
  clearNotifications();
  await navigate(loginPaths[side], {
    replace: true,
    state: { ...forceLeaveState, ...(from !== undefined && { from }) },
  });
  // 移る前に消すと、残っている画面が読み直す
  clearCache(client, side);
}
