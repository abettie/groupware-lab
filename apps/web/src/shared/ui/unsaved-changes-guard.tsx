import { useCallback, useState } from 'react';
import { Outlet, useBeforeUnload, useBlocker } from 'react-router';
import { DiscardDialog } from './discard-dialog.tsx';
import { UnsavedContext, type UnsavedEntry, type UnsavedScope } from './unsaved-context.ts';

/**
 * router の一番外の route に置く。useBlocker は router に 1 つしか使えないため、
 * 各 form はここに登録するだけにする。
 */
export function UnsavedChangesGuard() {
  const [{ scope, isDirty }] = useState(() => {
    const entries = new Set<UnsavedEntry>();
    const registry: UnsavedScope = {
      register: (entry) => {
        entries.add(entry);
        return () => entries.delete(entry);
      },
    };
    return { scope: registry, isDirty: () => [...entries].some((entry) => entry.isDirty()) };
  });

  const blocker = useBlocker(
    useCallback(
      ({
        currentLocation,
        nextLocation,
      }: {
        currentLocation: { pathname: string };
        nextLocation: { pathname: string };
      }) => currentLocation.pathname !== nextLocation.pathname && isDirty(),
      [isDirty],
    ),
  );
  useBeforeUnload(
    useCallback(
      (event) => {
        if (isDirty()) event.preventDefault();
      },
      [isDirty],
    ),
  );

  return (
    <UnsavedContext value={scope}>
      <Outlet />
      <DiscardDialog
        opened={blocker.state === 'blocked'}
        onKeep={() => blocker.reset?.()}
        onDiscard={() => blocker.proceed?.()}
      />
    </UnsavedContext>
  );
}
