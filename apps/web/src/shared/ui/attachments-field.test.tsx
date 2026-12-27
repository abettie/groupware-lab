import { AttachmentIds, type FileSummary } from '@groupware-lab/contract/common/file';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ApiError } from '../api/error.ts';
import { renderPage } from '../test/render.tsx';
import type { UploadFile, UploadOptions } from '../upload/uploader.ts';
import { AppForm } from './app-form.tsx';
import { AttachmentsField } from './attachments-field.tsx';
import { Dialog } from './dialog.tsx';
import { useSubmitBlock } from './submit-block.ts';
import { useAppForm } from './use-app-form.ts';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

interface Sending {
  file: File;
  options: UploadOptions;
  done: () => Promise<void>;
  fail: (error: Error) => Promise<void>;
  /** act の中で、まとめて完了させるとき */
  resolve: () => void;
}

function fakeUpload() {
  const sent: Sending[] = [];
  const upload: UploadFile = (file, options) =>
    new Promise((resolve, reject) => {
      const id = uuid(sent.length + 1);
      const finish = () => {
        resolve({ id, name: file.name, size: file.size });
      };
      sent.push({
        file,
        options,
        resolve: finish,
        done: () =>
          act(async () => {
            finish();
            await Promise.resolve();
          }),
        fail: (error) =>
          act(async () => {
            reject(error);
            await Promise.resolve();
          }),
      });
    });
  const at = (index: number) => {
    const sending = sent[index];
    if (!sending) throw new Error('送信していません');
    return sending;
  };
  return { upload, sent, at };
}

const schema = z.object({ fileIds: AttachmentIds });
const existing: FileSummary = { id: uuid(900), name: '既存.pdf', size: 2048 };

interface Props {
  upload: UploadFile;
  initial?: string[];
  maxCount?: number;
  onSubmit?: (values: { fileIds: string[] }) => Promise<void>;
  confirmLeave?: boolean;
  resetOnSave?: boolean;
}

function Form({
  upload,
  initial = [],
  maxCount,
  onSubmit = () => Promise.resolve(),
  confirmLeave,
  resetOnSave = false,
}: Props) {
  const form = useAppForm({ schema, initialValues: { fileIds: initial } });
  return (
    <AppForm
      form={form}
      submitLabel="保存"
      onSubmit={onSubmit}
      {...(resetOnSave && { onSuccess: form.reset })}
      {...(confirmLeave !== undefined && { confirmLeave })}
    >
      <AttachmentsField
        label="添付"
        purpose="bbs"
        upload={upload}
        initialFiles={[existing]}
        {...(maxCount !== undefined && { maxCount })}
        {...form.field('fileIds')}
      />
      <button type="button" onClick={form.reset}>
        初期化
      </button>
    </AppForm>
  );
}

function setup(props: Partial<Props> = {}) {
  const fake = fakeUpload();
  const onSubmit = vi.fn<(values: { fileIds: string[] }) => Promise<void>>(() => Promise.resolve());
  const page = renderPage(
    [
      { path: '/', element: <Form upload={fake.upload} onSubmit={onSubmit} {...props} /> },
      { path: '/next', element: <p>次の画面</p> },
    ],
    {},
  );
  const input = () => {
    const element = page.container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!element) throw new Error('input がありません');
    return element;
  };
  const choose = (...files: File[]) => page.user.upload(input(), files);
  const save = () => page.user.click(screen.getByRole('button', { name: '保存' }));
  const click = (name: string) => page.user.click(screen.getByRole('button', { name }));
  return { ...page, ...fake, onSubmit, choose, save, click };
}

const file = (name: string, content = 'x') => new File([content], name);

function stubDelete() {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(new Response(null, { status: 204 })),
  );
  vi.stubGlobal('fetch', fetch);
  return () => fetch.mock.calls.map(([url, init]) => `${init.method ?? ''} ${url}`);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AttachmentsField', () => {
  it('選ぶとすぐに 2 つまで送り、同時に完了しても、選んだ順に値へ入る', async () => {
    const page = setup();
    await page.choose(file('a.txt'), file('b.txt'), file('c.txt'));

    expect(page.sent).toHaveLength(2);
    expect(screen.getByText(/待っています/)).toBeDefined();
    expect(screen.getByRole('progressbar', { name: 'a.txt の送信の進み具合' })).toBeDefined();

    await act(async () => {
      page.at(0).options.onProgress(0.5);
      await Promise.resolve();
    });
    expect(screen.getByText(/送信中 50%/)).toBeDefined();

    await act(async () => {
      page.at(1).resolve();
      page.at(0).resolve();
      await Promise.resolve();
    });
    await page.at(2).done();

    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('log').textContent).toContain('a.txt を送信しました');
    await page.save();
    expect(page.onSubmit).toHaveBeenCalledWith({ fileIds: [uuid(1), uuid(2), uuid(3)] });
  });

  it('送信中は form を送らず、理由を出す', async () => {
    const page = setup();
    await page.choose(file('a.txt'));
    await page.save();

    expect(screen.getByRole('alert').textContent).toContain(
      'ファイルの送信が終わってから、もう一度お試しください',
    );
    expect(page.onSubmit).not.toHaveBeenCalled();

    await page.at(0).done();
    await page.save();
    expect(page.onSubmit).toHaveBeenCalledWith({ fileIds: [uuid(1)] });
  });

  it('失敗は理由を出して form を止め、もう一度送信できる', async () => {
    const page = setup();
    await page.choose(file('a.txt'));
    await page
      .at(0)
      .fail(new ApiError({ status: 413, code: 'payload_too_large', requestId: 'r1' }));

    expect(
      screen.getByText(/ファイルが大きすぎるか、保存できる容量の上限に達しています/).textContent,
    ).toContain('お問い合わせ番号: r1');
    await page.save();
    expect(screen.getByRole('alert').textContent).toContain(
      '送信できなかったファイルを、もう一度送信するか外してください',
    );
    expect(page.onSubmit).not.toHaveBeenCalled();

    await page.click('もう一度（a.txt）');
    await page.at(1).fail(new ApiError({ status: 409, code: 'upload_incomplete' }));
    expect(screen.getByText(/最後まで送信できませんでした/)).toBeDefined();

    await page.click('外す（a.txt）');
    await page.save();
    expect(page.onSubmit).toHaveBeenCalledWith({ fileIds: [] });
  });

  it('取り消すと中止して、次のファイルを送る', async () => {
    const page = setup();
    await page.choose(file('a.txt'), file('b.txt'), file('c.txt'));
    await page.click('取り消し（a.txt）');

    expect(page.at(0).options.signal.aborted).toBe(true);
    expect(page.sent).toHaveLength(3);
    expect(screen.queryByText('a.txt')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'ファイルを選ぶ' }));
  });

  it('新しく送ったものを外すと取り消し、すでにある添付は値から除くだけ', async () => {
    const requests = stubDelete();
    const page = setup({ initial: [existing.id] });
    expect(screen.getByText('既存.pdf')).toBeDefined();
    await page.choose(file('a.txt'));
    await page.at(0).done();

    await page.click('外す（既存.pdf）');
    expect(requests()).toEqual([]);
    await page.click('外す（a.txt）');
    expect(requests()).toEqual([`DELETE /api/uploads/${uuid(1)}`]);

    await page.save();
    expect(page.onSubmit).toHaveBeenCalledWith({ fileIds: [] });
  });

  it('最後の 1 件を外しても、送信中のものは残る', async () => {
    const page = setup({ initial: [existing.id] });
    await page.choose(file('a.txt'));
    await page.click('外す（既存.pdf）');

    expect(page.at(0).options.signal.aborted).toBe(false);
    expect(screen.getByText('a.txt')).toBeDefined();
  });

  it('個数、大きさ、種類を確かめ、そのファイルだけを断る', async () => {
    const page = setup({ maxCount: 2 });
    const large = file('large.bin');
    Object.defineProperty(large, 'size', { value: 100 * 1024 ** 2 + 1 });
    await page.choose(large, file('run.exe'), file('a.txt'), file('b.txt'), file('c.txt'));

    const text = screen.getByRole('alert').textContent;
    expect(text).toContain('large.bin: 1 ファイルは 100 MB までです');
    expect(text).toContain('run.exe: この種類のファイルは送信できません');
    expect(text).toContain('c.txt: 添付できるのは 2 件までです');
    expect(page.sent.map((sending) => sending.file.name)).toEqual(['a.txt', 'b.txt']);
  });

  it('drag and drop でも選べる', () => {
    const page = setup();
    const zone = screen.getByText('ここにドラッグ＆ドロップもできます');
    const dataTransfer = { types: ['Files'], files: [file('<script>alert(1)</script>.txt')] };

    expect(fireEvent.dragOver(zone, { dataTransfer })).toBe(false);
    fireEvent.drop(zone, { dataTransfer });

    // 名前は text としてだけ表示する。/ を含むため断られる
    expect(page.sent).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain('<script>alert(1)</script>.txt');
    expect(document.querySelector('script')).toBeNull();
  });

  it('完了を描画する前に取り消しを押しても、値に残らず、取り消しを送る', async () => {
    const requests = stubDelete();
    const page = setup();
    await page.choose(file('a.txt'));
    const cancel = screen.getByRole('button', { name: '取り消し（a.txt）' });
    await act(async () => {
      page.at(0).resolve();
      await Promise.resolve();
      await Promise.resolve();
      // まだ再描画されていない
      expect(cancel.textContent).toBe('取り消し');
      cancel.click();
    });

    expect(requests()).toEqual([`DELETE /api/uploads/${uuid(1)}`]);
    await page.save();
    expect(page.onSubmit).toHaveBeenCalledWith({ fileIds: [] });
  });

  it('完了したものがなくても、reset で送信を中止する', async () => {
    const page = setup();
    await page.choose(file('a.txt'));
    await page.click('初期化');

    expect(page.at(0).options.signal.aborted).toBe(true);
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('編集の reset は、送信中と送信済みの新しいものを取り消し、初期の添付に戻す', async () => {
    const requests = stubDelete();
    const page = setup({ initial: [existing.id] });
    await page.choose(file('a.txt'), file('b.txt'));
    await page.at(0).done();
    await page.click('外す（既存.pdf）');
    await page.click('初期化');

    expect(page.at(1).options.signal.aborted).toBe(true);
    expect(requests()).toEqual([`DELETE /api/uploads/${uuid(1)}`]);
    // 中止した後に完了しても、値に入らない
    await page.at(1).done();
    expect(screen.getByText('既存.pdf')).toBeDefined();
    expect(screen.queryByText('a.txt')).toBeNull();
    expect(screen.queryByText('b.txt')).toBeNull();
    await page.save();
    expect(page.onSubmit).toHaveBeenCalledWith({ fileIds: [existing.id] });
  });

  it.each([true, false])(
    '保存した添付には、reset で取り消しを送らない(%s)',
    async (resetOnSave) => {
      const requests = stubDelete();
      const page = setup({ resetOnSave });
      await page.choose(file('a.txt'));
      await page.at(0).done();
      await page.save();
      if (!resetOnSave) await page.click('初期化');

      expect(screen.queryByRole('list')).toBeNull();
      expect(requests()).toEqual([]);
    },
  );

  it('断った名前と一覧の名前は、bdi で囲む', async () => {
    const page = setup({ initial: [existing.id] });
    await page.choose(file('run.exe'));

    expect(screen.getByText('run.exe').tagName).toBe('BDI');
    expect(screen.getByText('既存.pdf').tagName).toBe('BDI');
  });

  it('form の reset で、表示も空にして送信を中止する', async () => {
    stubDelete();
    const page = setup();
    await page.choose(file('a.txt'), file('b.txt'));
    await page.at(0).done();
    await page.click('初期化');

    expect(screen.queryByRole('list')).toBeNull();
    expect(page.at(1).options.signal.aborted).toBe(true);
    await page.save();
    expect(page.onSubmit).toHaveBeenCalledWith({ fileIds: [] });
  });

  it('送信中は、値が変わっていなくても離れるときに確認し、離れると中止する', async () => {
    const page = setup();
    await page.choose(file('a.txt'));
    await act(() => page.router.navigate('/next'));
    await page.user.click(await screen.findByRole('button', { name: '破棄する' }));

    expect(await screen.findByText('次の画面')).toBeDefined();
    expect(page.at(0).options.signal.aborted).toBe(true);
  });

  it('confirmLeave が false の form は、送信中でも確認しない', async () => {
    const page = setup({ confirmLeave: false });
    await page.choose(file('a.txt'));
    await act(() => page.router.navigate('/next'));

    expect(screen.getByText('次の画面')).toBeDefined();
    expect(page.at(0).options.signal.aborted).toBe(true);
  });

  it('dialog を閉じると中止する', async () => {
    const fake = fakeUpload();
    function Page() {
      const [opened, setOpened] = useState(true);
      return (
        <Dialog
          title="追加"
          opened={opened}
          onClose={() => {
            setOpened(false);
          }}
        >
          <Form upload={fake.upload} />
        </Dialog>
      );
    }
    const { user } = renderPage(<Page />);
    const input = await waitFor(() => {
      const element = document.querySelector<HTMLInputElement>('input[type="file"]');
      if (!element) throw new Error('input がありません');
      return element;
    });
    await user.upload(input, file('a.txt'));
    await user.click(screen.getByRole('button', { name: '閉じる' }));
    await user.click(await screen.findByRole('button', { name: '破棄する' }));

    await waitFor(() => {
      expect(fake.at(0).options.signal.aborted).toBe(true);
    });
  });
});

describe('useSubmitBlock', () => {
  it('form の外では何もしない', () => {
    function Outside() {
      useSubmitBlock('理由');
      return <p>外</p>;
    }
    renderPage(<Outside />);
    expect(screen.getByText('外')).toBeDefined();
  });
});
