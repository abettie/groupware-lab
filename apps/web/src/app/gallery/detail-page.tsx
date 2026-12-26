import { formatDateTime } from '@groupware-lab/contract/common/datetime';
import { Button, Text, Title } from '@mantine/core';
import { useState } from 'react';
import { notifySuccess, Page, PlainText, QueryContent } from '../../shared/ui/index.ts';

const body = `HTML は文字のまま表示します: <b>太字ではない</b> <img src=x onerror=alert(1)>
詳しくは https://example.com/docs?page=1 をご覧ください。
（https://example.com/a_(b)）や https://example.com/。
javascript:alert(1) は link にしません。
${'長い単語'.repeat(30)}`;

export function DetailPage() {
  const [loaded, setLoaded] = useState(true);

  return (
    <Page
      title="詳細"
      backTo={{ to: '/', label: '一覧へ戻る' }}
      actions={
        <>
          <Button
            variant="default"
            onClick={() => {
              setLoaded(false);
              setTimeout(() => {
                setLoaded(true);
              }, 1500);
            }}
          >
            読み込み直す
          </Button>
          <Button
            onClick={() => {
              notifySuccess('通知の見本です');
            }}
          >
            通知を出す
          </Button>
        </>
      }
    >
      <QueryContent
        loading="detail"
        query={{
          data: loaded ? body : undefined,
          error: null,
          isFetching: !loaded,
          refetch: () => undefined,
        }}
      >
        {(text) => (
          <>
            <Text c="dimmed">{formatDateTime('2026-12-26T01:00:00.000Z')} 投稿</Text>
            <Title order={2} size="h3">
              本文
            </Title>
            <PlainText>{text}</PlainText>
          </>
        )}
      </QueryContent>
    </Page>
  );
}
