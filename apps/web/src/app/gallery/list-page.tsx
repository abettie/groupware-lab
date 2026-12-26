import { Button, SegmentedControl, Text } from '@mantine/core';
import { formatPeriod } from '@groupware-lab/contract/common/datetime';
import { formatUserName } from '@groupware-lab/contract/common/user';
import { useState } from 'react';
import { ApiError } from '../../shared/api/error.ts';
import { DataList, Page, QueryContent, type QueryState } from '../../shared/ui/index.ts';

interface Row {
  id: string;
  title: string;
  start: string;
  end: string;
  owner: { displayName: string; isDisabled: boolean };
}

const rows: Row[] = [
  {
    id: '1',
    title: '定例の打ち合わせ',
    start: '2026-12-26T01:00:00.000Z',
    end: '2026-12-26T02:00:00.000Z',
    owner: { displayName: '見本 太郎', isDisabled: false },
  },
  {
    id: '2',
    title: `とても長い件名${'の続き'.repeat(20)} https://example.com/${'a'.repeat(120)}`,
    start: '2026-12-26T13:00:00.000Z',
    end: '2026-12-26T15:00:00.000Z',
    owner: { displayName: '見本 花子', isDisabled: true },
  },
];

const states = ['data', 'empty', 'loading', 'error', 'refetch'] as const;
type StateName = (typeof states)[number];

const failure = new ApiError({ status: 503, code: 'unavailable', requestId: 'sample-request-id' });

export function ListPage() {
  const [name, setName] = useState<StateName>('data');
  const [count, setCount] = useState(rows.length);
  const [loadingMore, setLoadingMore] = useState(false);

  const items = Array.from({ length: count }, (_, index) => {
    const row = rows[index % rows.length];
    return row ? [{ ...row, id: String(index) }] : [];
  }).flat();

  const query: QueryState<Row[]> = {
    data: name === 'loading' || name === 'error' ? undefined : name === 'empty' ? [] : items,
    error: name === 'error' || name === 'refetch' ? failure : null,
    isFetching: false,
    refetch: () => {
      setName('data');
    },
  };

  return (
    <Page title="一覧" actions={<Button>新規作成</Button>}>
      <SegmentedControl
        data={states.map((state) => ({ value: state, label: state }))}
        value={name}
        onChange={(value) => {
          setName(states.find((state) => state === value) ?? 'data');
        }}
      />
      <QueryContent
        query={query}
        empty={{
          when: (data) => data.length === 0,
          message: '予定はまだありません。新規作成から追加してください',
          action: <Button>新規作成</Button>,
        }}
      >
        {(data) => (
          <DataList
            label="予定の一覧"
            items={data}
            getKey={(row) => row.id}
            title={{ header: '件名', cell: (row) => <Text inherit>{row.title}</Text> }}
            columns={[
              { key: 'period', header: '日時', cell: (row) => formatPeriod(row.start, row.end) },
              { key: 'owner', header: '登録者', cell: (row) => formatUserName(row.owner) },
            ]}
            rowActions={() => <Button variant="default">開く</Button>}
            more={{
              hasNextPage: count < 8,
              isFetchingNextPage: loadingMore,
              isFetchNextPageError: false,
              fetchNextPage: () => {
                setLoadingMore(true);
                setTimeout(() => {
                  setLoadingMore(false);
                  setCount((current) => current + rows.length);
                }, 800);
              },
            }}
          />
        )}
      </QueryContent>
    </Page>
  );
}
