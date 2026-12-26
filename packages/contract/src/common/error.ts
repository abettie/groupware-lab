import { z } from 'zod';

export const errorMessages = {
  invalid_request: '入力内容を確認してください',
  unauthenticated: 'ログインしてください',
  invalid_credentials: 'ログインできませんでした。入力内容を確認してください',
  forbidden: 'この操作を行う権限がありません',
  origin_mismatch: '画面を再読み込みしてから、もう一度お試しください',
  not_found: '見つかりません',
  version_conflict: 'ほかの人が先に変更しました。最新の内容を読み込んでください',
  invalid_state: '現在の状態では、この操作はできません。最新の状態を確認してください',
  payload_too_large: 'データの大きさが上限を超えています',
  rate_limited: '操作の回数が多すぎます。しばらくしてから、もう一度お試しください',
  internal_error: 'エラーが発生しました',
  unavailable: '現在ご利用いただけません。しばらくしてから、もう一度お試しください',
} as const satisfies Record<string, string>;

export type CommonErrorCode = keyof typeof errorMessages;

// 画面が古くても応答を読めるように、未知の code と項目は通す
export const ErrorOutput = z.object({
  error: z.object({
    code: z.string(),
    requestId: z.string(),
    fields: z.array(z.object({ path: z.string(), code: z.string() })).optional(),
  }),
});
export type ErrorOutput = z.infer<typeof ErrorOutput>;

function lookup(table: Readonly<Record<string, string>>, code: string): string | undefined {
  // constructor などの code で、object の継承した値を返さない
  return Object.hasOwn(table, code) ? table[code] : undefined;
}

export function errorMessage(
  code: string,
  featureMessages: Readonly<Record<string, string>> = {},
): string {
  return (
    lookup(featureMessages, code) ?? lookup(errorMessages, code) ?? errorMessages.internal_error
  );
}
