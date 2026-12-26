import { screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error.ts';
import { renderPage } from '../test/render.tsx';
import { ConfirmDialog } from './confirm-dialog.tsx';

function Host({
  onConfirm,
  onSuccess,
}: {
  onConfirm: () => Promise<string>;
  onSuccess?: (result: string) => void;
}) {
  const [opened, setOpened] = useState(true);
  return (
    <>
      <p>{opened ? '開いている' : '閉じた'}</p>
      <ConfirmDialog
        opened={opened}
        onClose={() => {
          setOpened(false);
        }}
        title="削除の確認"
        confirmLabel="削除する"
        tone="danger"
        onConfirm={onConfirm}
        {...(onSuccess && { onSuccess })}
        successMessage="削除しました"
      >
        この予定を削除します。
      </ConfirmDialog>
    </>
  );
}

const confirmButton = () => screen.getByRole('button', { name: '削除する' });

describe('ConfirmDialog', () => {
  it('初期の focus はキャンセルにする', async () => {
    renderPage(<Host onConfirm={() => Promise.resolve('x')} />);

    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'キャンセル' }));
    });
  });

  it('成功したら閉じて通知し、結果を渡す', async () => {
    const onSuccess = vi.fn();
    const { user } = renderPage(
      <Host onConfirm={() => Promise.resolve('x')} onSuccess={onSuccess} />,
    );

    await user.click(confirmButton());

    expect(await screen.findByText('削除しました')).toBeDefined();
    expect(screen.getByText('閉じた')).toBeDefined();
    expect(onSuccess).toHaveBeenCalledWith('x');
  });

  it('失敗は dialog の中に出し、閉じない', async () => {
    const error = new ApiError({ status: 403, code: 'forbidden', requestId: 'req-2' });
    const { user } = renderPage(<Host onConfirm={() => Promise.reject(error)} />);

    await user.click(confirmButton());

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('この操作を行う権限がありません');
    expect(alert.textContent).toContain('お問い合わせ番号: req-2');
    expect(screen.getByText('開いている')).toBeDefined();
  });

  it('2 回押しても 1 回だけ実行し、実行中はボタンを無効にする', async () => {
    const onConfirm = vi.fn(() => new Promise<string>(() => undefined));
    renderPage(<Host onConfirm={onConfirm} />);
    const button = confirmButton();

    button.click();
    button.click();

    expect(onConfirm).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'キャンセル' }).hasAttribute('disabled')).toBe(
        true,
      );
    });
  });
});

describe('閉じている途中の ConfirmDialog', () => {
  it('もう一度は実行しない', async () => {
    const original = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
      original(query.includes('reduced-motion') ? '(min-width: 9999px)' : query),
    );
    const onConfirm = vi.fn(() => Promise.resolve('x'));
    const { user } = renderPage(<Host onConfirm={onConfirm} />, { portals: true });
    const button = await screen.findByRole('button', { name: '削除する' });

    await user.click(button);
    await screen.findByText('閉じた');
    expect(button.isConnected).toBe(true);
    button.click();

    expect(onConfirm).toHaveBeenCalledOnce();
  });
});
