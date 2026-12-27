import { AttachmentIds, type FileSummary } from '@groupware-lab/contract/common/file';
import { Stack, TextInput, Title } from '@mantine/core';
import { z } from 'zod';
import { ApiError } from '../../shared/api/error.ts';
import {
  AppForm,
  AttachmentList,
  AttachmentsField,
  Page,
  useAppForm,
} from '../../shared/ui/index.ts';
import type { UploadFile } from '../../shared/upload/index.ts';

const existing: FileSummary[] = [
  { id: '00000000-0000-4000-8000-000000000001', name: '議事録.pdf', size: 1024 ** 2 * 1.5 },
  {
    id: '00000000-0000-4000-8000-000000000002',
    name: `とても長い名前の資料_${'あ'.repeat(60)}_${'abcdefghij'.repeat(6)}.xlsx`,
    size: 2048,
  },
];

// 名前に「失敗」を含むと、途中で失敗する
const upload: UploadFile = (file, { signal, onProgress }) =>
  new Promise((resolve, reject) => {
    let step = 0;
    const timer = setInterval(() => {
      step += 1;
      onProgress((file.size * step) / 10);
      if (step === 5 && file.name.includes('失敗')) {
        clearInterval(timer);
        reject(new ApiError({ status: 413, code: 'payload_too_large', requestId: 'sample-id' }));
      } else if (step === 10) {
        clearInterval(timer);
        resolve({ id: crypto.randomUUID(), name: file.name, size: file.size });
      }
    }, 500);
    signal.addEventListener('abort', () => {
      clearInterval(timer);
      reject(new DOMException('aborted', 'AbortError'));
    });
  });

// 本物と違ってファイルではないため、見本の画面が新しい tab に開く
const succeed = () =>
  Promise.resolve({ url: new URL('#/attachments?downloaded', window.location.href).href });
const fail = () =>
  Promise.reject(new ApiError({ status: 404, code: 'not_found', requestId: 'sample-id' }));

const schema = z.object({ title: z.string().min(1), fileIds: AttachmentIds });

export function AttachmentsPage() {
  const form = useAppForm({
    schema,
    initialValues: { title: '', fileIds: existing.map((file) => file.id) },
  });
  return (
    <Page title="添付" backTo={{ to: '/', label: '一覧へ戻る' }}>
      <Stack>
        <AppForm
          form={form}
          submitLabel="保存"
          successMessage="保存しました"
          onSubmit={() => Promise.resolve()}
          onSuccess={form.reset}
        >
          <TextInput label="件名" withAsterisk {...form.field('title')} />
          <AttachmentsField
            label="添付ファイル"
            purpose="bbs"
            upload={upload}
            initialFiles={existing}
            {...form.field('fileIds')}
          />
        </AppForm>
        <Title order={2} size="h4">
          取得(成功)
        </Title>
        <AttachmentList label="添付の一覧" files={existing} download={succeed} />
        <Title order={2} size="h4">
          取得(失敗)
        </Title>
        <AttachmentList label="失敗する添付の一覧" files={existing.slice(0, 1)} download={fail} />
      </Stack>
    </Page>
  );
}
