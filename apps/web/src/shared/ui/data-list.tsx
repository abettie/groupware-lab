import { Button, Card, Group, Stack, Table, VisuallyHidden } from '@mantine/core';
import { useEffect, useState, type ReactNode } from 'react';
import classes from './data-list.module.css';
import { MessageNotice } from './message-notice.tsx';
import { useIsMobile } from './use-is-mobile.ts';

export interface DataListColumn<T> {
  header: string;
  cell: (item: T) => ReactNode;
}

/** useInfiniteQuery の結果を渡せる形 */
export interface DataListMore {
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  isFetchNextPageError: boolean;
  fetchNextPage: () => unknown;
}

export interface DataListProps<T> {
  label: string;
  items: readonly T[];
  getKey: (item: T) => string;
  /** 行を見分ける列。スマートフォンではカードの見出しになる */
  title: DataListColumn<T>;
  columns: readonly (DataListColumn<T> & { key: string })[];
  rowActions?: (item: T) => ReactNode;
  more?: DataListMore;
  /** 続きを読むボタンの文 */
  moreLabel?: string;
}

function useOverflow() {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    if (!element) return undefined;
    const observer = new ResizeObserver(() => {
      setOverflowing(element.scrollWidth > element.clientWidth);
    });
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => {
      observer.disconnect();
    };
  }, [element]);
  return { ref: setElement, overflowing };
}

function Cards<T>({ label, items, getKey, title, columns, rowActions }: DataListProps<T>) {
  return (
    <ul aria-label={label} className={classes.cards}>
      {items.map((item) => (
        <Card component="li" withBorder key={getKey(item)} className={classes.card}>
          <div className={classes.cardTitle}>{title.cell(item)}</div>
          <dl className={classes.fields}>
            {columns.map((column) => (
              <div key={column.key} className={classes.field}>
                <dt>{column.header}</dt>
                <dd>{column.cell(item)}</dd>
              </div>
            ))}
          </dl>
          {rowActions && <Group mt="xs">{rowActions(item)}</Group>}
        </Card>
      ))}
    </ul>
  );
}

function ScrollTable<T>({ label, items, getKey, title, columns, rowActions }: DataListProps<T>) {
  const { ref, overflowing } = useOverflow();
  return (
    <div
      ref={ref}
      className={classes.scroll}
      // keyboard でも横に動かせるように、はみ出すときだけ focus できるようにする
      {...(overflowing && {
        tabIndex: 0,
        role: 'region',
        'aria-label': `${label}（横にスクロール）`,
      })}
    >
      <Table aria-label={label} striped>
        <Table.Thead>
          <Table.Tr>
            <Table.Th scope="col">{title.header}</Table.Th>
            {columns.map((column) => (
              <Table.Th scope="col" key={column.key}>
                {column.header}
              </Table.Th>
            ))}
            {rowActions && (
              <Table.Th scope="col">
                <VisuallyHidden>操作</VisuallyHidden>
              </Table.Th>
            )}
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {items.map((item) => (
            <Table.Tr key={getKey(item)}>
              <Table.Th scope="row" className={classes.rowTitle}>
                {title.cell(item)}
              </Table.Th>
              {columns.map((column) => (
                <Table.Td key={column.key}>{column.cell(item)}</Table.Td>
              ))}
              {rowActions && (
                <Table.Td>
                  <Group wrap="nowrap" justify="flex-end">
                    {rowActions(item)}
                  </Group>
                </Table.Td>
              )}
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </div>
  );
}

function More({ more, label = 'もっと見る' }: { more: DataListMore; label?: string }) {
  const next = () => void more.fetchNextPage();
  if (more.isFetchNextPageError) {
    return (
      <MessageNotice
        message="続きを読み込めませんでした"
        retrying={more.isFetchingNextPage}
        onRetry={next}
      />
    );
  }
  if (!more.hasNextPage) return null;
  return (
    <Button variant="default" loading={more.isFetchingNextPage} onClick={next}>
      {label}
    </Button>
  );
}

export function DataList<T>(props: DataListProps<T>) {
  const isMobile = useIsMobile();
  return (
    <Stack>
      {isMobile ? <Cards {...props} /> : <ScrollTable {...props} />}
      {props.more && (
        <More more={props.more} {...(props.moreLabel && { label: props.moreLabel })} />
      )}
    </Stack>
  );
}
