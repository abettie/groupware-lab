import { useForm, type UseFormReturnType } from '@mantine/form';
import type { z } from 'zod';

/** 日付や選択の欄は、未入力を null で持つ。null を許すかは schema が決める */
export type FormValues<Input> = { [K in keyof Input]-?: Input[K] | null };

type FieldName<Values> =
  Extract<keyof Values, string> | `${Extract<keyof Values, string>}.${string}`;

type InputProps = ReturnType<UseFormReturnType<Record<string, unknown>>['getInputProps']>;

export interface AppFormHandle<Input, Output> {
  /** 入力中の値。ほかの欄の値で表示を切り替えるときに使う */
  values: FormValues<Input>;
  /** 入力欄に spread する */
  field: (name: FieldName<Input>) => InputProps;
  /** Checkbox と Switch に spread する */
  checkbox: (name: FieldName<Input>) => InputProps;
  /** AppForm が使う */
  internal: {
    parse: () => z.ZodSafeParseResult<Output>;
    isDirty: () => boolean;
    markSaved: () => void;
    setErrors: (errors: Record<string, string>) => void;
    clearErrors: () => void;
  };
}

export function useAppForm<Schema extends z.ZodType<object, object>>({
  schema,
  initialValues,
}: {
  schema: Schema;
  initialValues: FormValues<z.input<Schema>>;
}): AppFormHandle<z.input<Schema>, z.output<Schema>> {
  // controlled にすると、field() の結果に key が要らず、独自の入力欄も値に追従する
  const form = useForm<FormValues<z.input<Schema>>>({ mode: 'controlled', initialValues });

  return {
    values: form.values,
    field: (name) => form.getInputProps(name),
    checkbox: (name) => form.getInputProps(name, { type: 'checkbox' }),
    internal: {
      parse: () => schema.safeParse(form.getValues(), { reportInput: true }),
      isDirty: () => form.isDirty(),
      markSaved: () => {
        form.resetDirty();
      },
      setErrors: form.setErrors,
      clearErrors: form.clearErrors,
    },
  };
}
