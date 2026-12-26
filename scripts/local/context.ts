import { chmodSync, mkdirSync } from 'node:fs';
import { repoPaths, slotConfig, type RepoPaths, type SlotConfig } from './config.ts';
import { detectWorktree, findSlot, type Worktree } from './slot.ts';

export interface Context {
  worktree: Worktree;
  paths: RepoPaths;
}

export function createContext(): Context {
  const worktree = detectWorktree(process.cwd());
  const paths = repoPaths(worktree.root);
  return { worktree, paths };
}

export function prepareLocalDir(paths: RepoPaths): void {
  mkdirSync(paths.localDir, { recursive: true, mode: 0o700 });
  // mode の指定は新しく作るときだけ効く
  chmodSync(paths.localDir, 0o700);
  mkdirSync(paths.home, { recursive: true, mode: 0o700 });
}

export function ownSlot({ worktree }: Context): SlotConfig | null {
  const slot = findSlot(worktree.slotsDir, worktree.root);
  return slot === null ? null : slotConfig(slot);
}

export function requireSlot(context: Context): SlotConfig {
  const config = ownSlot(context);
  if (config === null) throw new Error('先に npm run local -- up を実行してください');
  return config;
}
