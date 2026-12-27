import { Anchor, Button, Group, Text } from '@mantine/core';
import { Link } from 'react-router';
import { Page, type AppPath } from '../ui/index.ts';

function HomeLink({ to = '/' }: { to?: AppPath }) {
  // 文中の link ではないため、押す範囲を広げる
  return (
    <Anchor
      component={Link}
      to={to}
      display="inline-flex"
      mih="2.75rem"
      style={{ alignItems: 'center' }}
    >
      ホームへ戻る
    </Anchor>
  );
}

export function NotFoundPage() {
  return (
    <Page title="ページが見つかりません">
      <Text>URL を確認してください。</Text>
      <Group>
        <HomeLink />
      </Group>
    </Page>
  );
}

/** route の errorElement。例外の内容は表示しない */
export function RouteErrorPage({ home }: { home?: AppPath }) {
  return (
    <Page title="エラーが発生しました">
      <Text>画面を表示できませんでした。再読み込みしてください。</Text>
      <Group>
        <Button
          onClick={() => {
            window.location.reload();
          }}
        >
          再読み込み
        </Button>
        <HomeLink {...(home && { to: home })} />
      </Group>
    </Page>
  );
}
