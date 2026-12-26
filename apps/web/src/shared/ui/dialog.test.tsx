import { TextInput } from '@mantine/core';
import { screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { renderPage } from '../test/render.tsx';
import { AppForm } from './app-form.tsx';
import { Dialog } from './dialog.tsx';
import { useAppForm } from './use-app-form.ts';

const schema = z.object({ name: z.string() });

function Body({
  onSubmit,
  onClose,
}: {
  onSubmit: (values: { name: string }) => Promise<void>;
  onClose: () => void;
}) {
  const form = useAppForm({ schema, initialValues: { name: '' } });
  return (
    <AppForm
      form={form}
      onSubmit={onSubmit}
      onSuccess={onClose}
      onCancel={onClose}
      submitLabel="保存"
    >
      <TextInput label="名前" {...form.field('name')} />
    </AppForm>
  );
}

function Host({
  onSubmit = () => Promise.resolve(),
}: {
  onSubmit?: (values: { name: string }) => Promise<void>;
}) {
  const [opened, setOpened] = useState(true);
  const outer = useAppForm({ schema, initialValues: { name: '' } });
  const outerSubmit = vi.fn(() => Promise.resolve());
  const close = () => {
    setOpened(false);
  };
  return (
    <AppForm form={outer} onSubmit={outerSubmit} submitLabel="外の保存">
      <p>{opened ? '開いている' : '閉じた'}</p>
      <Dialog title="追加" opened={opened} onClose={close}>
        <Body onSubmit={onSubmit} onClose={close} />
      </Dialog>
    </AppForm>
  );
}

const name = () => screen.getByRole('textbox', { name: '名前' });
const closeButton = () => screen.getByRole('button', { name: '閉じる' });

describe('Dialog', () => {
  it('変更がなければ、そのまま閉じる', async () => {
    const { user } = renderPage(<Host />, { portals: true });

    await user.click(closeButton());

    expect(screen.getByText('閉じた')).toBeDefined();
  });

  it.each(['閉じるボタン', 'キャンセル', 'Escape'])(
    '変更があるときは、%sで閉じる前に確認する',
    async (how) => {
      const { user } = renderPage(<Host />, { portals: true });
      const leave = async () => {
        if (how === 'Escape') await user.type(name(), '{Escape}');
        else if (how === 'キャンセル') {
          await user.click(screen.getByRole('button', { name: 'キャンセル' }));
        } else await user.click(closeButton());
      };
      await user.type(name(), 'a');

      await leave();
      await user.click(await screen.findByRole('button', { name: '入力を続ける' }));
      expect(screen.getByText('開いている')).toBeDefined();

      await leave();
      await user.click(await screen.findByRole('button', { name: '破棄する' }));
      expect(screen.getByText('閉じた')).toBeDefined();
    },
  );

  it('送信中は閉じず、成功したら閉じる。外の form は送信しない', async () => {
    let finish: () => void = () => undefined;
    const onSubmit = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { user } = renderPage(<Host onSubmit={onSubmit} />, { portals: true });
    await user.type(name(), 'a');
    await user.click(screen.getByRole('button', { name: '保存' }));

    await user.click(closeButton());
    expect(screen.getByText('開いている')).toBeDefined();
    expect(screen.queryByRole('button', { name: '破棄する' })).toBeNull();

    finish();
    await waitFor(() => {
      expect(screen.getByText('閉じた')).toBeDefined();
    });
    expect(onSubmit).toHaveBeenCalledWith({ name: 'a' });
  });

  it('dialog の中の変更でも、画面の移動を確認する', async () => {
    const { user, router } = renderPage(<Host />, { portals: true });
    await user.type(name(), 'a');

    await router.navigate('/other');

    expect(await screen.findByRole('button', { name: '破棄する' })).toBeDefined();
    expect(router.state.location.pathname).toBe('/');
  });
});

function Opener() {
  const [opened, setOpened] = useState(false);
  const close = () => {
    setOpened(false);
  };
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpened(true);
        }}
      >
        追加する
      </button>
      <Dialog title="追加" opened={opened} onClose={close}>
        <Body onSubmit={() => Promise.resolve()} onClose={close} />
      </Dialog>
    </>
  );
}

describe('Dialog を閉じた後の focus', () => {
  it.each(['変更なしで閉じる', '破棄する', '保存する'])(
    '%sと、開いた button に戻る',
    async (how) => {
      const { user } = renderPage(<Opener />, { portals: true });
      const opener = screen.getByRole('button', { name: '追加する' });
      await user.click(opener);
      await waitFor(() => {
        expect(document.activeElement).not.toBe(opener);
      });

      if (how === '変更なしで閉じる') await user.click(closeButton());
      else {
        await user.type(name(), 'a');
        if (how === '保存する') await user.click(screen.getByRole('button', { name: '保存' }));
        else {
          await user.type(name(), '{Escape}');
          await user.click(await screen.findByRole('button', { name: '破棄する' }));
        }
      }

      await waitFor(() => {
        expect(screen.queryByRole('textbox')).toBeNull();
      });
      // 後から focus を動かす処理が終わっても、戻ったままであること
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(document.activeElement).toBe(opener);
    },
  );
});

describe('閉じている途中の dialog', () => {
  it('transition の間に 2 回目を送れない', async () => {
    // 動きを減らす設定を外して、閉じる transition がある状態にする
    const original = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
      original(query.includes('reduced-motion') ? '(min-width: 9999px)' : query),
    );
    const onSubmit = vi.fn(() => Promise.resolve());
    const { user } = renderPage(<Host onSubmit={onSubmit} />, { portals: true });
    const input = await screen.findByRole('textbox', { name: '名前' });
    const form = input.closest('form');
    await user.type(input, 'a');

    await user.click(screen.getByRole('button', { name: '保存' }));
    await screen.findByText('閉じた');
    expect(form?.isConnected).toBe(true);
    form?.requestSubmit();

    expect(onSubmit).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(form?.isConnected).toBe(false);
    });
  });
});
