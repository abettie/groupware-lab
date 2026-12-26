import { composeWorkingDirs } from './docker.ts';

/** 同じ名前の namespace を使う、ほかの clone や worktree のコンテナを操作しない */
export async function assertOwnContainers(namespace: string, root: string): Promise<void> {
  const other = (await composeWorkingDirs(namespace)).find((directory) => directory !== root);
  if (other !== undefined) {
    throw new Error(`${namespace} は別の場所の環境なので中断します: ${other || '(不明)'}`);
  }
}
