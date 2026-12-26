import { describeError } from '../api/error.ts';
import { MessageNotice } from './message-notice.tsx';

export interface ErrorNoticeProps {
  /** null と undefined は何も描画しない。useMutation の error をそのまま渡せる */
  error: unknown;
  errorMessages?: Readonly<Record<string, string>>;
  onRetry?: () => void;
  retrying?: boolean;
}

export function ErrorNotice({ error, errorMessages, onRetry, retrying = false }: ErrorNoticeProps) {
  if (error === null || error === undefined) return null;
  const { message, requestId } = describeError(error, errorMessages);
  return (
    <MessageNotice
      message={message}
      requestId={requestId}
      retrying={retrying}
      {...(onRetry && { onRetry })}
    />
  );
}
