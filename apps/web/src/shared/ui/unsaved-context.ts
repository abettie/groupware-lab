import { createContext, useContext, useEffect, useRef } from 'react';

export interface UnsavedEntry {
  isDirty: () => boolean;
  isSubmitting: () => boolean;
}

export interface UnsavedScope {
  register: (entry: UnsavedEntry) => () => void;
  /** 画面を移らずに閉じる操作の前に、確認を挟む(dialog の中だけ) */
  requestLeave?: (action: () => void) => void;
  /** dialog が閉じ始めているか。閉じる transition の間も中身は残る */
  isClosing?: () => boolean;
}

export const UnsavedContext = createContext<UnsavedScope | null>(null);

export function useUnsavedScope(): UnsavedScope {
  const scope = useContext(UnsavedContext);
  if (!scope) throw new Error('UnsavedChangesGuard の中で使ってください');
  return scope;
}

export function useUnsavedEntry(entry: UnsavedEntry): UnsavedScope {
  const scope = useUnsavedScope();
  const latest = useRef(entry);
  useEffect(() => {
    latest.current = entry;
  });
  useEffect(
    () =>
      scope.register({
        isDirty: () => latest.current.isDirty(),
        isSubmitting: () => latest.current.isSubmitting(),
      }),
    [scope],
  );
  return scope;
}
