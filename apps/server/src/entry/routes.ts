import type { AnyRoute } from '../platform/http/index.ts';

/** すべての API。機能は、自分の routes.ts の一覧をここに足す */
export const apiRoutes = [
  // 機能ごとに 1 行(`...{機能}Routes,`)を、機能の名前の順に足す
] as const satisfies readonly AnyRoute[];
