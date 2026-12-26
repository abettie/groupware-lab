import { Alert, Button, Text } from '@mantine/core';

export interface MessageNoticeProps {
  message: string;
  requestId?: string | null;
  onRetry?: () => void;
  retrying?: boolean;
}

/** 部品の内部用。機能からは ErrorNotice に例外を渡す */
export function MessageNotice({
  message,
  requestId,
  onRetry,
  retrying = false,
}: MessageNoticeProps) {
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
