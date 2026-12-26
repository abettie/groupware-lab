import { formatDate, formatMonth, formatPeriod } from '@groupware-lab/contract/common/datetime';
import { Code, Stack, Text } from '@mantine/core';
import { useState } from 'react';
import { DateField, DateTimeField, MonthField, Page } from '../../shared/ui/index.ts';

export function DateTimePage() {
  const [date, setDate] = useState<string | null>('2026-12-26');
  const [instant, setInstant] = useState<string | null>('2026-12-26T01:00:00.000Z');
  const [month, setMonth] = useState<string | null>('2026-12');

  return (
    <Page title="日時">
      <Stack>
        <DateTimeField label="打刻の時刻" value={instant} onChange={setInstant} clearable />
        <Code>{instant ?? 'null'}</Code>
        <DateField label="日付" value={date} onChange={setDate} clearable />
        <Code>{date ?? 'null'}</Code>
        <MonthField label="年月" value={month} onChange={setMonth} clearable />
        <Code>{month ?? 'null'}</Code>
        <Text>{formatDate(date ?? '2026-12-26')}</Text>
        <Text>{formatMonth(month ?? '2026-12')}</Text>
        <Text>{formatPeriod('2026-12-26T13:00:00.000Z', '2026-12-26T15:00:00.000Z')}</Text>
        <Text>{formatPeriod('2026-12-26T13:00:00.000Z', '2026-12-26T16:00:00.000Z')}</Text>
      </Stack>
    </Page>
  );
}
