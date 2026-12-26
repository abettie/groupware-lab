import { Modal } from '@mantine/core';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { DiscardDialog } from './discard-dialog.tsx';
import {
  UnsavedContext,
  useUnsavedScope,
  type UnsavedEntry,
  type UnsavedScope,
} from './unsaved-context.ts';
import { useIsMobile } from './use-is-mobile.ts';

export interface DialogProps {
  title: string;
  opened: boolean;
  onClose: () => void;
  children: ReactNode;
}

/**
 * 閉じたら、開く前の場所に focus を戻す。
 * Mantine の returnFocus は、確認を重ねるために trapFocus を切り替えると、戻す先を dialog の中に変えてしまう。
 */
function useReturnFocus(opened: boolean) {
  useEffect(() => {
    if (!opened) return undefined;
    // focus の trap は後から focus を移すため、ここではまだ開く前の要素にある
    const opener = document.activeElement;
    return () => {
      const current = document.activeElement;
      const lost = current === document.body || current?.closest('[role="dialog"]') != null;
      if (lost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opened]);
}

export function Dialog({ title, opened, onClose, children }: DialogProps) {
  const isMobile = useIsMobile();
  const parent = useUnsavedScope();
  useReturnFocus(opened);
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const [keepFocus, setKeepFocus] = useState(true);
  const openedRef = useRef(opened);
  useLayoutEffect(() => {
    openedRef.current = opened;
  }, [opened]);
  const [{ scope, requestLeave }] = useState(() => {
    const entries = new Set<UnsavedEntry>();
    const request = (action: () => void) => {
      const forms = [...entries];
      if (forms.some((form) => form.isSubmitting())) return;
      if (forms.some((form) => form.isDirty())) {
        setKeepFocus(true);
        setLeave(() => action);
      } else action();
    };
    const inner: UnsavedScope = {
      register: (entry) => {
        entries.add(entry);
        // 画面の移動も止められるように、外側にも登録する
        const unregister = parent.register(entry);
        return () => {
          entries.delete(entry);
          unregister();
        };
      },
      requestLeave: request,
      isClosing: () => !openedRef.current || parent.isClosing?.() === true,
    };
    return { scope: inner, requestLeave: request };
  });

  // 日付の選択など、手前に開いた別の層の Escape では閉じない(Mantine の処理は層を区別しない)
  const closeByEscape = (event: KeyboardEvent<HTMLDivElement>) => {
    const { target, currentTarget } = event;
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    if (!(target instanceof Element) || !currentTarget.contains(target)) return;
    if (target.getAttribute('data-mantine-stop-propagation') === 'true') return;
    requestLeave(onClose);
  };

  return (
    <>
      <Modal
        opened={opened}
        onClose={() => {
          requestLeave(onClose);
        }}
        title={title}
        fullScreen={isMobile}
        size="lg"
        closeOnEscape={false}
        returnFocus={false}
        trapFocus={leave === null}
        onKeyDown={closeByEscape}
      >
        <UnsavedContext value={scope}>{children}</UnsavedContext>
      </Modal>
      <DiscardDialog
        opened={opened && leave !== null}
        // 破棄するときは dialog ごと閉じる。確認の側が中に focus を戻すと、開く前の場所に戻せない
        returnFocus={keepFocus}
        onKeep={() => {
          setKeepFocus(true);
          setLeave(null);
        }}
        onDiscard={() => {
          setKeepFocus(false);
          setLeave(null);
          leave?.();
        }}
      />
    </>
  );
}
