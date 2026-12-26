import { useForm, type UseFormReturnType } from '@mantine/form';
import { useState } from 'react';
import type { z } from 'zod';

/** 日付や選択の欄は、未入力を null で持つ。null を許すかは schema が決める */
export type FormValues<Input> = { [K in keyof Input]-?: Input[K] | null };

type Keys<Input> = Extract<keyof Input, string>;

/** 値の型(null と undefined を除く)が Type の項目 */
type KeysOf<Input, Type> = {
  [K in Keys<Input>]: [NonNullable<Input[K]>] extends [Type] ? K : never;
}[Keys<Input>];

/** object と配列の項目の中は、`.` でつないで指定する */
type NestedName<Input> = `${KeysOf<Input, object>}.${string}`;

export type BooleanName<Input> = KeysOf<Input, boolean> | NestedName<Input>;
export type NumberName<Input> = KeysOf<Input, number> | NestedName<Input>;
export type FieldName<Input> =
  Exclude<Keys<Input>, KeysOf<Input, boolean> | KeysOf<Input, number>> | NestedName<Input>;

type InputProps = ReturnType<UseFormReturnType<Record<string, unknown>>['getInputProps']>;

export interface AppFormHandle<Input, Output> {
  /** 入力中の値。ほかの欄の値で表示を切り替えるときに使う */
  values: FormValues<Input>;
  /** 入力欄に spread する */
  field: (name: FieldName<Input>) => InputProps;
  /** Checkbox と Switch に spread する */
  checkbox: (name: BooleanName<Input>) => InputProps;
  /** NumberInput に spread する。空の欄は null として持つ */
  number: (name: NumberName<Input>) => InputProps;
  setValue: <K extends Keys<Input>>(name: K, value: FormValues<Input>[K]) => void;
  /** 初期値に戻し、未変更にする */
  reset: () => void;
  /** AppForm が使う */
  internal: {
    getValues: () => Record<string, unknown>;
    parse: () => z.ZodSafeParseResult<Output>;
    isDirty: () => boolean;
    /** 送信した値を、保存済みの基準にする */
    markSaved: (sent: Record<string, unknown>) => void;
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
  const [initial] = useState<Record<string, unknown>>(initialValues);
  // controlled にすると、field() の結果に key が要らず、独自の入力欄も値に追従する
  const form = useForm<Record<string, unknown>>({ mode: 'controlled', initialValues: initial });

  return {
    // setFieldValue の path の型は型引数のままでは解決できないため、Mantine には広い型で持たせる
    values: form.values as FormValues<z.input<Schema>>,
    field: (name) => form.getInputProps(name),
    checkbox: (name) => form.getInputProps(name, { type: 'checkbox' }),
    number: (name) => {
      // path を型引数の型のまま渡すと、Mantine の型が解決できない
      const path: string = name;
      const props = form.getInputProps(path);
      const current: unknown = props.value;
      return {
        ...props,
        value: current ?? '',
        onChange: (value: unknown) => {
          form.setFieldValue(path, value === '' ? null : value);
        },
      };
    },
    setValue: (name, value) => {
      const path: string = name;
      const next: unknown = value;
      form.setFieldValue(path, next);
    },
    reset: () => {
      // markSaved で基準が変わっているため、初期値に戻してから reset する
      form.setInitialValues(initial);
      form.reset();
    },
    internal: {
      getValues: form.getValues,
      parse: () => schema.safeParse(form.getValues(), { reportInput: true }),
      isDirty: () => form.isDirty(),
      markSaved: form.resetDirty,
      setErrors: form.setErrors,
      clearErrors: form.clearErrors,
    },
  };
}
