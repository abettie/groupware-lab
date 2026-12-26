import { DateString, InstantString, MonthString } from '@groupware-lab/contract/common/datetime';
import {
  Checkbox,
  Group,
  MultiSelect,
  NumberInput,
  PasswordInput,
  Radio,
  Select,
  Switch,
  Textarea,
  TextInput,
} from '@mantine/core';
import { z } from 'zod';
import { ApiError } from '../../shared/api/error.ts';
import {
  AppForm,
  DateField,
  DateTimeField,
  MonthField,
  useAppForm,
} from '../../shared/ui/index.ts';

const schema = z.object({
  title: z.string().trim().min(1).max(20),
  body: z.string().max(200),
  count: z.number().min(1).max(10),
  password: z.string().min(8),
  room: z.string(),
  members: z.array(z.string()).min(2),
  visibility: z.enum(['all', 'members']),
  agree: z.boolean().refine((value) => value, '同意が必要です'),
  notify: z.boolean(),
  startsAt: InstantString,
  dueDate: DateString,
  month: MonthString.nullable(),
  result: z.enum(['success', 'fields', 'failure']),
});

const failures = {
  fields: new ApiError({
    status: 400,
    code: 'invalid_request',
    requestId: 'sample-request-id',
    fields: [{ path: 'title', code: 'invalid' }],
  }),
  failure: new ApiError({ status: 409, code: 'version_conflict', requestId: 'sample-request-id' }),
};

interface Props {
  onSaved?: () => void;
  onCancel?: () => void;
}

export function SampleForm({ onSaved, onCancel }: Props) {
  const form = useAppForm({
    schema,
    initialValues: {
      title: '',
      body: '',
      count: 1,
      password: '',
      room: null,
      members: [],
      visibility: 'all',
      agree: false,
      notify: true,
      startsAt: null,
      dueDate: null,
      month: null,
      result: 'success',
    },
  });

  return (
    <AppForm
      form={form}
      submitLabel="保存"
      successMessage="保存しました"
      {...(onSaved && { onSuccess: onSaved })}
      {...(onCancel && { onCancel })}
      onSubmit={({ result }) =>
        new Promise<void>((resolve, reject) => {
          setTimeout(() => {
            if (result === 'success') resolve();
            else reject(failures[result]);
          }, 1000);
        })
      }
    >
      <Radio.Group label="送信の結果(見本の切り替え)" {...form.field('result')}>
        <Group>
          <Radio value="success" label="成功" />
          <Radio value="fields" label="項目のエラー" />
          <Radio value="failure" label="失敗" />
        </Group>
      </Radio.Group>
      <TextInput label="件名" withAsterisk {...form.field('title')} />
      <Textarea label="本文" autosize minRows={3} {...form.field('body')} />
      <NumberInput label="人数" {...form.number('count')} />
      <PasswordInput label="パスワード" withAsterisk {...form.field('password')} />
      <Select
        label="場所"
        data={['会議室 A', '会議室 B']}
        clearable
        withAsterisk
        {...form.field('room')}
      />
      <MultiSelect
        label="参加者"
        data={['見本 太郎', '見本 花子', '見本 次郎']}
        withAsterisk
        {...form.field('members')}
      />
      <Radio.Group label="公開範囲" {...form.field('visibility')}>
        <Group>
          <Radio value="all" label="全員" />
          <Radio value="members" label="参加者" />
        </Group>
      </Radio.Group>
      <DateTimeField
        label="開始"
        withAsterisk
        minuteStep={15}
        clearable
        {...form.field('startsAt')}
      />
      <DateField label="締切日" withAsterisk clearable {...form.field('dueDate')} />
      <MonthField label="対象月" clearable {...form.field('month')} />
      <Switch label="通知する" {...form.checkbox('notify')} />
      <Checkbox label="内容を確認した" {...form.checkbox('agree')} />
    </AppForm>
  );
}
