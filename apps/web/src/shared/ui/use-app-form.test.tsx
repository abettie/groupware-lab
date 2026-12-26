import { Checkbox, NumberInput, TextInput } from '@mantine/core';
import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { renderPage } from '../test/render.tsx';
import { AppForm } from './app-form.tsx';
import { useAppForm } from './use-app-form.ts';

const schema = z.object({
  comment: z.string().min(1),
  hours: z.number().nullable(),
  done: z.boolean(),
  tags: z.array(z.string()),
  period: z.object({ from: z.string() }),
});

const initialValues = { comment: '', hours: null, done: false, tags: [], period: { from: '' } };

function Form({ onSubmit }: { onSubmit: (values: z.output<typeof schema>) => Promise<void> }) {
  const form = useAppForm({ schema, initialValues });
  return (
    <>
      <AppForm
        form={form}
        onSubmit={onSubmit}
        onSuccess={() => {
          form.reset();
        }}
        submitLabel="送信"
      >
        <TextInput label="コメント" {...form.field('comment')} />
        <NumberInput label="時間" {...form.number('hours')} />
        <Checkbox label="完了" {...form.checkbox('done')} />
      </AppForm>
      <button
        type="button"
        onClick={() => {
          form.setValue('comment', '定型文');
        }}
      >
        定型文
      </button>
    </>
  );
}

// 型の確認。実行はしない
export function TypeCheck() {
  const form = useAppForm({ schema, initialValues });
  form.field('comment');
  form.field('tags');
  form.field('tags.0');
  form.field('period.from');
  form.number('hours');
  form.checkbox('done');
  form.setValue('hours', 1);
  // @ts-expect-error -- 型で止まること: ない項目
  form.field('other');
  // @ts-expect-error -- 型で止まること: 文字の項目に . は付けられない
  form.field('comment.a');
  // @ts-expect-error -- 型で止まること: boolean は checkbox を使う
  form.field('done');
  // @ts-expect-error -- 型で止まること: 数は number を使う
  form.field('hours');
  // @ts-expect-error -- 型で止まること: checkbox は boolean の項目だけ
  form.checkbox('comment');
  // @ts-expect-error -- 型で止まること: number は数の項目だけ
  form.number('comment');
  // @ts-expect-error -- 型で止まること: 型の違う値
  form.setValue('hours', 'a');
  return null;
}

const comment = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'コメント' });
const hours = () => screen.getByRole<HTMLInputElement>('textbox', { name: '時間' });
const submit = () => screen.getByRole('button', { name: '送信' });

function unloadBlocked(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('useAppForm', () => {
  it('number は空の欄を null にして持つ', async () => {
    const onSubmit = vi.fn(() => Promise.resolve());
    const { user } = renderPage(<Form onSubmit={onSubmit} />);
    await user.type(comment(), 'a');
    await user.type(hours(), '8');
    await user.clear(hours());
    expect(hours().value).toBe('');

    await user.click(submit());

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ hours: null }));
  });

  it('onSuccess の reset で、初期値に戻して未変更にする', async () => {
    const { user } = renderPage(<Form onSubmit={() => Promise.resolve()} />);
    await user.type(comment(), 'a');
    await user.click(screen.getByRole('checkbox', { name: '完了' }));

    await user.click(submit());

    await waitFor(() => {
      expect(comment().value).toBe('');
    });
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: '完了' }).checked).toBe(false);
    expect(unloadBlocked()).toBe(false);
  });

  it('setValue で値を入れると未保存になる', async () => {
    const { user } = renderPage(<Form onSubmit={() => Promise.resolve()} />);

    await user.click(screen.getByRole('button', { name: '定型文' }));

    expect(comment().value).toBe('定型文');
    expect(unloadBlocked()).toBe(true);
  });

  it('送信中に書き足した内容は、成功後も未保存のままにする', async () => {
    let finish: () => void = () => undefined;
    function Keep() {
      const form = useAppForm({ schema, initialValues });
      return (
        <AppForm
          form={form}
          submitLabel="送信"
          onSubmit={() =>
            new Promise<void>((resolve) => {
              finish = resolve;
            })
          }
        >
          <TextInput label="コメント" {...form.field('comment')} />
        </AppForm>
      );
    }
    const { user } = renderPage(<Keep />);
    await user.type(comment(), 'a');
    await user.click(submit());
    await user.type(comment(), 'b');

    finish();

    await waitFor(() => {
      expect(submit().hasAttribute('data-loading')).toBe(false);
    });
    expect(unloadBlocked()).toBe(true);
  });
});
