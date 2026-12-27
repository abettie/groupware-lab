import { Button, Group, Stack } from '@mantine/core';
import { fieldErrorMessage, fieldErrorMessages } from '@groupware-lab/contract/common/field-error';
import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from 'react';
import { useNavigation } from 'react-router';
import { ApiError, describeError } from '../api/error.ts';
import { MessageNotice } from './message-notice.tsx';
import { notifySuccess } from './notify.ts';
import { report } from './report-error.ts';
import { SubmitBlockContext, type SubmitBlock } from './submit-block.ts';
import { useUnsavedEntry } from './unsaved-context.ts';
import type { AppFormHandle } from './use-app-form.ts';

export interface AppFormProps<Input, Output, Result> {
  form: AppFormHandle<Input, Output>;
  onSubmit: (values: Output) => Promise<Result>;
  /** 検証の後、送る前に利用者に確かめる。false なら送らず、入力はそのまま残る */
  beforeSubmit?: (values: Output) => Promise<boolean>;
  /** 画面の移動はここで行う。onSubmit の中で移ると、未保存の確認が出る */
  onSuccess?: (result: Result) => void;
  successMessage?: string;
  submitLabel: string;
  onCancel?: () => void;
  /** false なら、入力が残っていても離れるときの確認を出さない */
  confirmLeave?: boolean;
  errorMessages?: Readonly<Record<string, string>>;
  /** この code の失敗は、指定した項目の下に出す */
  errorFields?: Readonly<Record<string, string>>;
  children: ReactNode;
}

interface Failure {
  message: string;
  requestId: string | null;
}

interface FieldProblem {
  path: string;
  message: string;
}

const focusable = 'input:not([type="hidden"]), textarea, select, button, [tabindex]';

const pathOf = (element: Element) => element.getAttribute('data-path') ?? '';

/** 入力欄がある項目と、ないものに分ける */
function assign(root: HTMLElement, problems: readonly FieldProblem[]) {
  const shown = new Set([...root.querySelectorAll('[data-path]')].map(pathOf));
  const fields = new Map<string, string>();
  const others: string[] = [];
  for (const { path, message } of problems) {
    // 配列の要素の誤り(tags.0)は、まとめて選ぶ欄(tags)に出す
    const parts = path.split('.');
    while (parts.length > 0 && !shown.has(parts.join('.'))) parts.pop();
    const name = parts.join('.');
    if (name === '') others.push(message);
    else if (!fields.has(name)) fields.set(name, message);
  }
  return { fields: Object.fromEntries(fields), others };
}

export function AppForm<Input, Output, Result>({
  form,
  onSubmit,
  beforeSubmit,
  onSuccess,
  successMessage,
  submitLabel,
  onCancel,
  confirmLeave = true,
  errorMessages,
  errorFields,
  children,
}: AppFormProps<Input, Output, Result>) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ paths: string[] } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  // 送信中。dialog はこの間は閉じない
  const sending = useRef(false);
  // 次の送信を受け付けない。成功した後は、onSuccess の結果が描画されるまで続ける
  const locked = useRef(false);
  const [succeeded, setSucceeded] = useState(0);
  useEffect(() => {
    locked.current = false;
  }, [succeeded]);
  // lazy の route へ移る間は、画面が残っていても送れないようにする
  const navigating = useNavigation().state !== 'idle';
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // 中の欄が登録した「今は送れない」理由
  const [blocks] = useState(() => new Set<() => SubmitBlock | null>());
  const activeBlocks = () => [...blocks].map((read) => read()).filter((block) => block !== null);
  const register = useCallback(
    (read: () => SubmitBlock | null) => {
      blocks.add(read);
      return () => {
        blocks.delete(read);
      };
    },
    [blocks],
  );
  const { subscribe } = form.internal;
  const blockScope = useMemo(
    () => ({ pending, register, subscribe }),
    [pending, register, subscribe],
  );

  const scope = useUnsavedEntry({
    isDirty: () =>
      confirmLeave && (form.internal.isDirty() || activeBlocks().some((block) => block.unsaved)),
    isSubmitting: () => sending.current,
  });

  useEffect(() => {
    if (!focusRequest) return;
    const fields = formRef.current?.querySelectorAll<HTMLElement>('[data-path]') ?? [];
    const first = [...fields].find((element) => focusRequest.paths.includes(pathOf(element)));
    if (!first) return;
    const target = first.matches(focusable) ? first : first.querySelector<HTMLElement>(focusable);
    target?.focus();
  }, [focusRequest]);

  /** 入力欄に出せなかった誤りを返す */
  const showFieldErrors = (problems: readonly FieldProblem[]): string[] => {
    if (!formRef.current) return [];
    const { fields, others } = assign(formRef.current, problems);
    form.internal.setErrors(fields);
    setFocusRequest({ paths: Object.keys(fields) });
    return others;
  };

  const showSubmitError = (error: unknown) => {
    const { message, requestId } = describeError(error, errorMessages);
    if (error instanceof ApiError && error.fields.length > 0) {
      const messages: Readonly<Record<string, string>> = fieldErrorMessages;
      const others = showFieldErrors(
        error.fields.map(({ path, code }) => ({
          path,
          message: (Object.hasOwn(messages, code) && messages[code]) || fieldErrorMessages.invalid,
        })),
      );
      if (others.length === 0) return;
    }
    if (error instanceof ApiError && errorFields && Object.hasOwn(errorFields, error.code)) {
      const path = errorFields[error.code] ?? '';
      if (showFieldErrors([{ path, message }]).length === 0) return;
    }
    setFailure({ message, requestId });
  };

  const submit = async () => {
    if (locked.current || navigating || scope.isClosing?.()) return;
    setFailure(null);
    form.internal.clearErrors();

    const reasons = [...new Set(activeBlocks().map((block) => block.message))];
    if (reasons.length > 0) {
      setFailure({ message: reasons.join('。'), requestId: null });
      return;
    }

    const parsed = form.internal.parse();
    if (!parsed.success) {
      const others = showFieldErrors(
        parsed.error.issues.map((issue) => ({
          path: issue.path.map(String).join('.'),
          message: fieldErrorMessage(issue),
        })),
      );
      if (others.length > 0) {
        setFailure({ message: [...new Set(others)].join('、'), requestId: null });
      }
      return;
    }

    locked.current = true;
    if (beforeSubmit && !(await beforeSubmit(parsed.data))) {
      locked.current = false;
      return;
    }
    sending.current = true;
    setPending(true);
    const sent = form.internal.getValues();
    let result: Result;
    try {
      result = await onSubmit(parsed.data);
    } catch (error) {
      sending.current = false;
      locked.current = false;
      setPending(false);
      showSubmitError(error);
      return;
    }
    sending.current = false;
    // onSuccess で画面を移るときに止められないように、先に保存済みにする
    form.internal.markSaved(sent);
    if (successMessage) notifySuccess(successMessage);
    try {
      if (mounted.current) onSuccess?.(result);
    } catch (error) {
      // 送信は成功しているため、form のエラーにはしない
      report(error);
    }
    // router の画面の移動と同じ描画で解除する
    startTransition(() => {
      setPending(false);
      setSucceeded((count) => count + 1);
    });
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    // dialog の中の form の送信は、React の上では外側の form にも伝わる
    event.stopPropagation();
    void submit();
  };

  const cancel =
    onCancel &&
    (() => {
      if (scope.requestLeave) scope.requestLeave(onCancel);
      else onCancel();
    });

  return (
    <form ref={formRef} noValidate onSubmit={handleSubmit}>
      <Stack>
        {failure && <MessageNotice message={failure.message} requestId={failure.requestId} />}
        <SubmitBlockContext value={blockScope}>{children}</SubmitBlockContext>
        <Group justify="flex-end">
          {cancel && (
            <Button variant="default" disabled={pending} onClick={cancel}>
              キャンセル
            </Button>
          )}
          <Button type="submit" loading={pending} disabled={navigating}>
            {submitLabel}
          </Button>
        </Group>
      </Stack>
    </form>
  );
}
