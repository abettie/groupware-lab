import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MAX_SLOT, slotConfig } from './config.ts';

export interface Worktree {
  root: string;
  mainRoot: string;
  slotsDir: string;
  /** git worktree list にある path。directory が一時的に見えなくても持ち主とみなす */
  listed: string[];
}

export interface SlotStore {
  slotsDir: string;
  /** その namespace のコンテナや volume が残っているか */
  hasResources: (namespace: string) => Promise<boolean>;
  log: (message: string) => void;
}

export function detectWorktree(cwd: string): Worktree {
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 10_000 }).trim();
  const root = git('rev-parse', '--show-toplevel');
  const commonDir = resolve(cwd, git('rev-parse', '--git-common-dir'));
  const listed = parseWorktreeList(git('worktree', 'list', '--porcelain'));
  const slotsDir = join(commonDir, 'groupware-local/slots');
  return { root, mainRoot: dirname(commonDir), slotsDir, listed };
}

export function parseWorktreeList(porcelain: string): string[] {
  return porcelain
    .split('\n')
    .flatMap((line) => (line.startsWith('worktree ') ? [line.slice('worktree '.length)] : []));
}

const slotFile = (slotsDir: string, slot: number) => join(slotsDir, `${String(slot)}.json`);

/** 登録がなければ null。書きかけなどで読めない登録は、使用中とみなせるように空文字を返す */
export function slotOwner(slotsDir: string, slot: number): string | null {
  const file = slotFile(slotsDir, slot);
  if (!existsSync(file)) return null;
  try {
    const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof data === 'object' && data !== null && 'path' in data) return String(data.path);
  } catch {
    // 下で空文字を返す
  }
  return '';
}

export function findSlot(slotsDir: string, root: string): number | null {
  for (let slot = 0; slot <= MAX_SLOT; slot += 1) {
    if (slotOwner(slotsDir, slot) === root) return slot;
  }
  return null;
}

function createExclusive(file: string, content: string): boolean {
  try {
    writeFileSync(file, content, { flag: 'wx' });
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') return false;
    throw error;
  }
}

/** 読めない登録や場所(空文字)は、持ち主ありとみなす */
export const hasOwner = (path: string, listed: string[]) =>
  path === '' || existsSync(path) || listed.includes(path);

/** directory がないのに持ち主とみなすのは、git worktree list に残っている場合 */
export function ownedSlotMessage(slot: number, owner: string): string {
  const message = `slot ${String(slot)} には持ち主がいます。その worktree で destroy してください`;
  if (owner === '' || existsSync(owner)) return message;
  return `${message}(worktree を消した後なら git worktree prune を実行してからやり直してください)`;
}

const isStale = (owner: string | null, listed: string[]) =>
  owner !== null && !hasOwner(owner, listed);

export const lockFile = (slotsDir: string, slot: number) => `${slotFile(slotsDir, slot)}.lock`;

export const lockedMessage = (slotsDir: string, slot: number) =>
  `slot ${String(slot)} は別の処理が使用中です。ほかに実行中の処理がなければ、` +
  `途中で止まった処理の lock を削除してください: ${lockFile(slotsDir, slot)}`;

/** 取れたら解放する関数を返す。同じ slot の再利用と削除が重ならないようにする */
export function lockSlot(slotsDir: string, slot: number): (() => void) | null {
  mkdirSync(slotsDir, { recursive: true });
  const lock = lockFile(slotsDir, slot);
  if (!createExclusive(lock, '')) return null;
  return () => {
    rmSync(lock, { force: true });
  };
}

async function hasLeftovers(store: SlotStore, slot: number): Promise<boolean> {
  if (!(await store.hasResources(slotConfig(slot).namespace))) return false;
  store.log(
    `slot ${String(slot)} はコンテナか volume が残っているので使いません` +
      `(持ち主がいなければ片付け: npm run local -- destroy --slot ${String(slot)})`,
  );
  return true;
}

async function reclaim(
  store: SlotStore,
  listed: string[],
  slot: number,
  content: string,
): Promise<boolean> {
  const unlock = lockSlot(store.slotsDir, slot);
  if (unlock === null) {
    store.log(lockedMessage(store.slotsDir, slot));
    return false;
  }
  try {
    if (!isStale(slotOwner(store.slotsDir, slot), listed)) return false;
    if (await hasLeftovers(store, slot)) return false;
    writeFileSync(slotFile(store.slotsDir, slot), content);
    return true;
  } finally {
    unlock();
  }
}

/** 主 worktree は 0 で固定。自分の登録がなければ、別の clone の環境が残っていないか確かめる */
async function claimMain(store: SlotStore, root: string, content: string): Promise<number> {
  if (slotOwner(store.slotsDir, 0) !== root && (await hasLeftovers(store, 0))) {
    throw new Error('slot 0 は使えません。別の clone の環境が残っていないか確かめてください');
  }
  writeFileSync(slotFile(store.slotsDir, 0), content);
  return 0;
}

export async function claimSlot(store: SlotStore, worktree: Worktree): Promise<number> {
  const { root, mainRoot, listed } = worktree;
  mkdirSync(store.slotsDir, { recursive: true });
  const content = `${JSON.stringify({ path: root })}\n`;
  if (root === mainRoot) return claimMain(store, root, content);
  const own = findSlot(store.slotsDir, root);
  if (own !== null) return own;

  for (let slot = 1; slot <= MAX_SLOT; slot += 1) {
    const owner = slotOwner(store.slotsDir, slot);
    if (owner === null) {
      if (await hasLeftovers(store, slot)) continue;
      if (createExclusive(slotFile(store.slotsDir, slot), content)) return slot;
    } else if (isStale(owner, listed)) {
      if (await reclaim(store, listed, slot, content)) return slot;
    }
  }
  throw new Error('空いている slot がありません(npm run local -- list で確認してください)');
}

/** 確認したときと同じ持ち主の登録だけを消す */
export function releaseSlot(slotsDir: string, slot: number, owner: string | null): void {
  if (owner === null || slotOwner(slotsDir, slot) !== owner) return;
  rmSync(slotFile(slotsDir, slot), { force: true });
}
