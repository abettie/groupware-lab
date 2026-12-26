import type { QueryClient } from '@tanstack/react-query';
import type { NavigateOptions } from 'react-router';
import { clearNotifications, forceLeaveState } from '../../shared/ui/index.ts';

/** ログアウトしたときと、session が切れたときの移動。from は戻り先 */
export async function leaveToLogin(
  navigate: (to: string, options: NavigateOptions) => void | Promise<void>,
  client: QueryClient,
  from?: string,
): Promise<void> {
  clearNotifications();
  await navigate('/login', {
    replace: true,
    state: { ...forceLeaveState, ...(from !== undefined && { from }) },
  });
  // 移る前に消すと、残っている画面が読み直す
  client.clear();
}
