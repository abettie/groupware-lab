import { Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { fetchHealth } from '../shared/api/health.ts';
import { Page } from '../shared/ui/index.ts';

/** T-41 でポータルに置き換える */
export function Home() {
  const health = useQuery({ queryKey: ['health', 'status'], queryFn: fetchHealth, retry: false });
  let message = '確認しています';
  if (health.isSuccess) message = 'API に接続しました';
  if (health.isError) message = 'API に接続できません';

  return (
    <Page title="ホーム">
      <Text role="status">{message}</Text>
    </Page>
  );
}
