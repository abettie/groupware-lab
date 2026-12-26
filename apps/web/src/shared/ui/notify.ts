import { notifications } from '@mantine/notifications';
import { describeError } from '../api/error.ts';

export function notifySuccess(message: string): void {
  notifications.show({ message, color: 'green' });
}

/** 画面の中に出す場所がない操作の失敗 */
export function notifyError(error: unknown): void {
  const { message, requestId } = describeError(error);
  notifications.show({
    message: requestId ? `${message}（お問い合わせ番号: ${requestId}）` : message,
    color: 'red',
  });
}

/** 利用者が替わるときに、前の人の通知を残さない */
export function clearNotifications(): void {
  notifications.clean();
}
