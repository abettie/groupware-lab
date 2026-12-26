import { Alert, Button, Text } from '@mantine/core';

export interface ErrorNoticeProps {
  message: string;
  requestId?: string | null;
  onRetry?: () => void;
  retrying?: boolean;
}

export function ErrorNotice({ message, requestId, onRetry, retrying = false }: ErrorNoticeProps) {
  return (
    <Alert color="red" role="alert">
      <Text>{message}</Text>
      {requestId && <Text size="sm">お問い合わせ番号: {requestId}</Text>}
      {onRetry && (
        <Button mt="xs" variant="default" loading={retrying} onClick={onRetry}>
          再試行
        </Button>
      )}
    </Alert>
  );
}
