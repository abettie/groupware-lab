import { Container } from '@mantine/core';
import { ApiError } from '../api/error.ts';
import { ErrorNotice } from '../ui/index.ts';
import { Loading } from '../ui/loading.tsx';

/** ログイン中の人を読めるまで、枠の代わりに出す */
export function SessionPending({
  error,
  retrying,
  onRetry,
}: {
  error: Error | null;
  retrying: boolean;
  onRetry: () => void;
}) {
  // 401 は app.tsx がログイン画面に移すので、待つ表示のままにする
  const failed = error && !(error instanceof ApiError && error.code === 'unauthenticated');
  return (
    <Container component="main" size="xs" py="xl">
      {failed ? (
        <ErrorNotice error={error} retrying={retrying} onRetry={onRetry} />
      ) : (
        <Loading variant="detail" />
      )}
    </Container>
  );
}
