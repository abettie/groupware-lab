import { TextInput } from '@mantine/core';
import { act, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { renderPage } from '../test/render.tsx';
import { AppForm } from './app-form.tsx';
import { forceLeaveState } from './leave-state.ts';
import { useAppForm } from './use-app-form.ts';

function Form({ confirmLeave }: { confirmLeave?: boolean }) {
  const form = useAppForm({ schema: z.object({ a: z.string() }), initialValues: { a: '' } });
  return (
    <AppForm
      form={form}
      submitLabel="送る"
      onSubmit={() => Promise.resolve()}
      {...(confirmLeave !== undefined && { confirmLeave })}
    >
      <TextInput label="欄" {...form.field('a')} />
    </AppForm>
  );
}

async function show(confirmLeave?: boolean) {
  const page = renderPage(
    [
      { path: '/', element: <Form {...(confirmLeave !== undefined && { confirmLeave })} /> },
      { path: '/next', element: <p>次の画面</p> },
    ],
    {},
  );
  await page.user.type(screen.getByLabelText('欄'), 'x');
  return page;
}

describe('未保存の確認を出さない移動', () => {
  it('forceLeaveState を付けた移動は、確認を出さない', async () => {
    const { router } = await show();

    await act(() => router.navigate('/next', { state: forceLeaveState }));

    expect(screen.getByText('次の画面')).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('確認を出している間でも、移れる', async () => {
    const { router } = await show();
    await act(() => router.navigate('/next'));
    expect(await screen.findByRole('dialog')).toBeDefined();

    await act(() => router.navigate('/next', { state: forceLeaveState }));

    expect(screen.getByText('次の画面')).toBeDefined();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('confirmLeave が false の form は、確認を出さない', async () => {
    const { router } = await show(false);

    await act(() => router.navigate('/next'));

    expect(screen.getByText('次の画面')).toBeDefined();
  });
});
