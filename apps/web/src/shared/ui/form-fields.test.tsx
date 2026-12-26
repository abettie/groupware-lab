import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { DateString, InstantString, MonthString } from '@groupware-lab/contract/common/datetime';
import { renderPage } from '../test/render.tsx';
import { AppForm } from './app-form.tsx';
import { DateField } from './date-field.tsx';
import { DateTimeField } from './date-time-field.tsx';
import { MonthField } from './month-field.tsx';
import { useAppForm } from './use-app-form.ts';

const schema = z.object({ startsAt: InstantString, date: DateString, month: MonthString });

function Form({
  values,
  onSubmit,
}: {
  values: { startsAt: string | null; date: string | null; month: string | null };
  onSubmit: (values: z.output<typeof schema>) => Promise<void>;
}) {
  const form = useAppForm({ schema, initialValues: values });
  return (
    <AppForm form={form} onSubmit={onSubmit} submitLabel="保存">
      <DateTimeField label="開始" withAsterisk {...form.field('startsAt')} />
      <DateField label="締切" {...form.field('date')} />
      <MonthField label="対象月" {...form.field('month')} />
    </AppForm>
  );
}

describe('日時の欄と AppForm', () => {
  it('未入力を項目に出し、最初の欄に focus する', async () => {
    const onSubmit = vi.fn(() => Promise.resolve());
    const { user } = renderPage(
      <Form values={{ startsAt: null, date: null, month: null }} onSubmit={onSubmit} />,
    );

    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(screen.getAllByText('入力してください')).toHaveLength(3);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '開始' }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('値をそのまま送る', async () => {
    const onSubmit = vi.fn(() => Promise.resolve());
    const values = { startsAt: '2026-12-26T01:00:00.000Z', date: '2026-12-31', month: '2027-01' };
    const { user } = renderPage(<Form values={values} onSubmit={onSubmit} />);

    await user.click(screen.getByRole('button', { name: '保存' }));

    expect(onSubmit).toHaveBeenCalledWith(values);
  });
});
