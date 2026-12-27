import { formatDateTime } from '@groupware-lab/contract/common/datetime';
import { useInfiniteQuery } from '@tanstack/react-query';
import { DataList, Page, QueryContent } from '../../shared/ui/index.ts';
import { auditLogsQuery } from './api.ts';
import { actionLabel, actorLabel, detailLines, targetLabel } from './audit-labels.ts';

export function AuditLogPage() {
  const query = useInfiniteQuery(auditLogsQuery);

  return (
    <Page title="監査ログ">
      <QueryContent
        query={query}
        empty={{
          when: (data) => data.pages.every((page) => page.items.length === 0),
          message: '記録はまだありません',
        }}
      >
        {(data) => (
          <DataList
            label="監査ログの一覧"
            items={data.pages.flatMap((page) => page.items)}
            getKey={(log) => log.id}
            title={{ header: '日時', cell: (log) => formatDateTime(log.occurredAt) }}
            columns={[
              { key: 'actor', header: '操作した人', cell: actorLabel },
              { key: 'action', header: '操作', cell: (log) => actionLabel(log.action) },
              { key: 'target', header: '対象', cell: targetLabel },
              {
                key: 'detail',
                header: '内容',
                cell: (log) => {
                  const lines = detailLines(log.detail);
                  if (lines.length === 0) return '-';
                  return lines.map((line) => <div key={line.key}>{line.text}</div>);
                },
              },
              { key: 'ip', header: 'IP', cell: (log) => log.ipAddress ?? '-' },
            ]}
            more={query}
            moreLabel="さらに表示"
          />
        )}
      </QueryContent>
    </Page>
  );
}
