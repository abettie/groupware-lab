import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import type { FormEvent } from './use-app-form.ts';

export interface SubmitBlock {
  message: string;
  /** 離れると失われる作業があり、確認が必要 */
  unsaved: boolean;
}

export interface SubmitBlockScope {
  /** form が送信している間 */
  pending: boolean;
  register: (read: () => SubmitBlock | null) => () => void;
  subscribe: (listener: (event: FormEvent) => void) => () => void;
}

export const SubmitBlockContext = createContext<SubmitBlockScope | null>(null);

/**
 * AppForm の中の欄が「今は送れない」理由を登録する。null なら登録しないのと同じ。
 * form の外では何もしない。
 */
export function useSubmitBlock(message: string | null, { unsaved = false } = {}): void {
  const register = useContext(SubmitBlockContext)?.register;
  const latest = useRef<SubmitBlock | null>(null);
  // 描画の直後の操作でも読めるように、layout effect で反映する
  useLayoutEffect(() => {
    latest.current = message === null ? null : { message, unsaved };
  });
  useLayoutEffect(() => register?.(() => latest.current), [register]);
}

export function useFormPending(): boolean {
  return useContext(SubmitBlockContext)?.pending ?? false;
}

/** AppForm の送信の成功と reset を受け取る。form の外では何も起きない */
export function useFormEvents(listener: (event: FormEvent) => void): void {
  const subscribe = useContext(SubmitBlockContext)?.subscribe;
  const latest = useRef(listener);
  useLayoutEffect(() => {
    latest.current = listener;
  });
  useLayoutEffect(
    () =>
      subscribe?.((event) => {
        latest.current(event);
      }),
    [subscribe],
  );
}
