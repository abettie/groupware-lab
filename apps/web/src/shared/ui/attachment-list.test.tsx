import { act, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/error.ts';
import { renderPage } from '../test/render.tsx';
import { AttachmentList } from './attachment-list.tsx';
import { openDownload } from './open-download.ts';

vi.mock('./open-download.ts', () => ({ openDownload: vi.fn() }));

beforeEach(() => {
  vi.mocked(openDownload).mockReset().mockReturnValue(true);
});

const files = [{ id: 'f1', name: '<script>alert(1)</script>', size: 1536 }];
const button = () => screen.getByRole('button', { name: /alert/ });

describe('AttachmentList', () => {
  it('押すと URL を取って移る。名前は text で、URL を link に残さない', async () => {
    let resolve: (value: { url: string }) => void = () => undefined;
    const download = vi.fn(
      () =>
        new Promise<{ url: string }>((done) => {
          resolve = done;
        }),
    );
    const { user, container } = renderPage(
      <AttachmentList label="添付" files={files} download={download} />,
    );
    expect(button().textContent).toBe('<script>alert(1)</script>（1.5 KB）');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('bdi')?.textContent).toBe('<script>alert(1)</script>');

    await user.click(button());
    await user.click(button());
    expect(download).toHaveBeenCalledTimes(1);
    expect(download).toHaveBeenCalledWith('f1');
    await act(async () => {
      resolve({ url: 'https://s3.example/o?sig=1' });
      await Promise.resolve();
    });

    expect(openDownload).toHaveBeenCalledWith('https://s3.example/o?sig=1');
    expect(container.querySelector('a')).toBeNull();
  });

  it.each(['javascript:alert(1)', 'data:text/html,x'])('%s は開かない', async (url) => {
    const { user } = renderPage(
      <AttachmentList label="添付" files={files} download={() => Promise.resolve({ url })} />,
    );
    await user.click(button());

    expect((await screen.findByRole('alert')).textContent).toBe('エラーが発生しました');
    expect(openDownload).not.toHaveBeenCalled();
  });

  it('開けなかったら、もう一度押すように出す', async () => {
    vi.mocked(openDownload).mockReturnValue(false);
    const { user } = renderPage(
      <AttachmentList
        label="添付"
        files={files}
        download={() => Promise.resolve({ url: 'https://s3.example/o' })}
      />,
    );
    await user.click(button());

    expect((await screen.findByRole('alert')).textContent).toContain('もう一度押してください');
  });

  it('失敗を表示する', async () => {
    const { user } = renderPage(
      <AttachmentList
        label="添付"
        files={files}
        download={() => Promise.reject(new ApiError({ status: 404, code: 'not_found' }))}
      />,
    );
    await user.click(button());

    expect((await screen.findByRole('alert')).textContent).toBe('見つかりません');
  });

  it('空なら何も出さない', () => {
    renderPage(
      <AttachmentList label="添付" files={[]} download={() => Promise.resolve({ url: '' })} />,
    );
    expect(screen.queryByRole('list')).toBeNull();
  });
});
