import { TextInput, Checkbox, Radio, Group, Select, MultiSelect, NumberInput } from '@mantine/core';
import { screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiError } from '../api/error.ts';
import { renderPage } from '../test/render.tsx';
import { AppForm } from './app-form.tsx';
import { useAppForm } from './use-app-form.ts';

const schema = z.object({
  title: z.string().trim().min(1).max(10),
  count: z.number().min(1),
  kind: z.enum(['a', 'b']),
  tags: z.array(z.string()).min(1),
  agree: z.boolean(),
});
type Output = z.output<typeof schema>;

const initial = { title: '', count: 1, kind: 'a' as const, tags: ['x'], agree: false };

function TestForm({
  onSubmit,
  onCancel,
  values = initial,
}: {
  onSubmit: (values: Output) => Promise<string>;
  onCancel?: () => void;
  values?: Parameters<typeof useAppForm<typeof schema>>[0]['initialValues'];
}) {
  const form = useAppForm({ schema, initialValues: values });
  const navigate = useNavigate();
  return (
    <AppForm
      form={form}
      onSubmit={onSubmit}
      onSuccess={(path) => void navigate(path)}
      successMessage="保存しました"
      submitLabel="保存"
      errorMessages={{ facility_already_reserved: '予約済みです' }}
      {...(onCancel && { onCancel })}
    >
      <TextInput label="件名" withAsterisk {...form.field('title')} />
      <NumberInput label="人数" {...form.number('count')} />
      <Radio.Group label="種類" {...form.field('kind')}>
        <Group>
          <Radio value="a" label="甲" />
          <Radio value="b" label="乙" />
        </Group>
      </Radio.Group>
      <MultiSelect label="タグ" data={['x', 'y']} {...form.field('tags')} />
      <Select label="選択" data={['a', 'b']} {...form.field('kind')} />
      <Checkbox label="同意する" {...form.checkbox('agree')} />
    </AppForm>
  );
}

function setup(props: Parameters<typeof TestForm>[0]) {
  return renderPage(
    [
      { path: '/', element: <TestForm {...props} /> },
      { path: '/done', element: <p>移動先</p> },
      { path: '/other', element: <p>別の画面</p> },
    ],
    {},
  );
}

const title = () => screen.getByRole('textbox', { name: '件名' });
const save = () => screen.getByRole('button', { name: '保存' });

describe('AppForm', () => {
  it('検証して、誤りの項目に文を出し、最初の項目に focus する', async () => {
    const onSubmit = vi.fn(() => Promise.resolve('/done'));
    const { user } = setup({ onSubmit, values: { ...initial, count: 0 } });

    await user.click(save());

    expect(screen.getByText('入力してください')).toBeDefined();
    expect(screen.getByText('1 以上の値を入力してください')).toBeDefined();
    expect(document.activeElement).toBe(title());
    expect(onSubmit).not.toHaveBeenCalled();

    await user.type(title(), 'a');
    expect(screen.queryByText('入力してください')).toBeNull();
  });

  it('parse した値を渡し、成功したら確認なしで移動する', async () => {
    const onSubmit = vi.fn(() => Promise.resolve('/done'));
    const { user, router } = setup({ onSubmit });

    await user.type(title(), '  会議  ');
    await user.click(screen.getByRole('checkbox', { name: '同意する' }));
    await user.click(screen.getByRole('radio', { name: '乙' }));
    await user.click(save());

    expect(await screen.findByText('移動先')).toBeDefined();
    expect(router.state.location.pathname).toBe('/done');
    expect(await screen.findByText('保存しました')).toBeDefined();
    expect(onSubmit).toHaveBeenCalledWith({
      title: '会議',
      count: 1,
      kind: 'b',
      tags: ['x'],
      agree: true,
    });
  });

  it('server の項目のエラーは欄の下に、欄のないものは先頭に出す', async () => {
    const error = new ApiError({
      status: 400,
      code: 'invalid_request',
      requestId: 'req-1',
      fields: [
        { path: 'title', code: 'too_long' },
        { path: 'tags.0', code: 'invalid' },
      ],
    });
    const { user } = setup({ onSubmit: () => Promise.reject(error) });

    await user.type(title(), 'a');
    await user.click(save());

    expect(await screen.findByText('文字数が多すぎます')).toBeDefined();
    expect(screen.getByText('正しい形式で入力してください')).toBeDefined();
    expect(screen.queryByRole('alert')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(title());
    });
  });

  it.each([
    [
      new ApiError({ status: 400, code: 'invalid_request', fields: [{ path: 'x', code: 'y' }] }),
      '入力内容を確認してください',
    ],
    [new ApiError({ status: 409, code: 'facility_already_reserved' }), '予約済みです'],
    [new TypeError('x'), '通信できませんでした。接続を確認してください'],
  ])('欄に出せないエラーは先頭に出す: %s', async (error, message) => {
    const { user } = setup({ onSubmit: () => Promise.reject(error) });

    await user.type(title(), 'a');
    await user.click(save());

    expect((await screen.findByRole('alert')).textContent).toContain(message);
  });

  it('同じ tick の 2 回の送信は 1 回にする', async () => {
    let finish: (path: string) => void = () => undefined;
    const onSubmit = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const { user } = setup({ onSubmit });
    await user.type(title(), 'a');

    const form = title().closest('form');
    form?.requestSubmit();
    form?.requestSubmit();
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    finish('/done');
    expect(await screen.findByText('移動先')).toBeDefined();
  });

  it('変更があるまま移動するときは確認する', async () => {
    const { user, router } = setup({ onSubmit: () => Promise.resolve('/done') });
    await user.type(title(), 'a');

    await router.navigate('/other');
    await user.click(await screen.findByRole('button', { name: '入力を続ける' }));
    expect(router.state.location.pathname).toBe('/');

    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);

    await router.navigate('/other');
    await user.click(await screen.findByRole('button', { name: '破棄する' }));
    expect(await screen.findByText('別の画面')).toBeDefined();
  });

  it('変更がなければ、また hash だけの変更では確認しない', async () => {
    const { user, router } = setup({ onSubmit: () => Promise.resolve('/done') });
    await router.navigate('/other');
    expect(await screen.findByText('別の画面')).toBeDefined();

    await router.navigate('/');
    await user.type(await screen.findByRole('textbox', { name: '件名' }), 'a');
    await router.navigate('/#section');

    expect(screen.queryByRole('button', { name: '破棄する' })).toBeNull();
  });

  it('画面を離れた後は onSuccess を呼ばない', async () => {
    let finish: () => void = () => undefined;
    const onSuccess = vi.fn();
    function Toggle() {
      const [shown, setShown] = useState(true);
      const form = useAppForm({ schema: z.object({}), initialValues: {} });
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setShown(false);
            }}
          >
            閉じる
          </button>
          {shown && (
            <AppForm
              form={form}
              submitLabel="保存"
              onSuccess={onSuccess}
              onSubmit={() =>
                new Promise<void>((resolve) => {
                  finish = resolve;
                })
              }
            >
              x
            </AppForm>
          )}
        </>
      );
    }
    const { user } = renderPage(<Toggle />);

    await user.click(save());
    await user.click(screen.getByRole('button', { name: '閉じる' }));
    finish();
    await Promise.resolve();

    expect(onSuccess).not.toHaveBeenCalled();
  });
});

describe('AppForm の二重送信', () => {
  it('成功後の移動が終わるまでは送れない', async () => {
    const onSubmit = vi.fn(() => Promise.resolve('/slow'));
    const { user } = renderPage(
      [
        { path: '/', element: <TestForm onSubmit={onSubmit} /> },
        { path: '/slow', lazy: () => new Promise<never>(() => undefined) },
      ],
      {},
    );
    await user.type(title(), 'a');

    await user.click(save());
    await waitFor(() => {
      expect(save().hasAttribute('disabled')).toBe(true);
    });
    title().closest('form')?.requestSubmit();

    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('同じ画面に残る form は、成功後にもう一度送れる', async () => {
    const onSubmit = vi.fn(() => Promise.resolve('/'));
    const { user } = setup({ onSubmit });
    await user.type(title(), 'a');

    await user.click(save());
    await waitFor(() => {
      expect(save().hasAttribute('data-loading')).toBe(false);
    });
    await user.click(save());

    expect(onSubmit).toHaveBeenCalledTimes(2);
  });
});

describe('AppForm の onSuccess の例外', () => {
  it('送信の失敗として表示せず、報告して、もう一度送れる', async () => {
    const report = vi.fn();
    vi.stubGlobal('reportError', report);
    const error = new Error('after success');
    const onSubmit = vi.fn(() => Promise.resolve());
    function Throws() {
      const form = useAppForm({ schema: z.object({}), initialValues: {} });
      return (
        <AppForm
          form={form}
          submitLabel="保存"
          onSubmit={onSubmit}
          onSuccess={() => {
            throw error;
          }}
        >
          x
        </AppForm>
      );
    }
    const { user } = renderPage(<Throws />);

    await user.click(save());
    await waitFor(() => {
      expect(save().hasAttribute('data-loading')).toBe(false);
    });
    expect(report).toHaveBeenCalledWith(error);
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(save());
    expect(onSubmit).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });
});
