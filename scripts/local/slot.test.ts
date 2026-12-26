import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  claimSlot,
  findSlot,
  lockSlot,
  ownedSlotMessage,
  parseWorktreeList,
  releaseSlot,
  slotOwner,
  type SlotStore,
} from './slot.ts';

let directory = '';
let slotsDir = '';

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'gwlab-slot-'));
  slotsDir = join(directory, 'slots');
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

const store = (remaining = false): SlotStore => ({
  slotsDir,
  hasResources: () => Promise.resolve(remaining),
  log: () => undefined,
});

function worktree(name: string) {
  const root = join(directory, name);
  mkdirSync(root, { recursive: true });
  return { root, mainRoot: join(directory, 'main'), slotsDir, listed: [] as string[] };
}

describe('claimSlot', () => {
  it('主 worktree は 0、ほかは 1 から割り当てて、次も同じ番号を返す', async () => {
    expect(await claimSlot(store(), worktree('main'))).toBe(0);
    expect(await claimSlot(store(), worktree('a'))).toBe(1);
    expect(await claimSlot(store(), worktree('b'))).toBe(2);
    expect(await claimSlot(store(), worktree('a'))).toBe(1);
    expect(findSlot(slotsDir, worktree('b').root)).toBe(2);
  });

  it('持ち主の path がなくなった slot を再利用する', async () => {
    const gone = worktree('gone');
    await claimSlot(store(), gone);
    rmSync(gone.root, { recursive: true });
    const next = worktree('next');
    expect(await claimSlot(store(), next)).toBe(1);
    expect(slotOwner(slotsDir, 1)).toBe(next.root);
  });

  it('コンテナや volume が残る slot は飛ばす', async () => {
    const gone = worktree('gone');
    await claimSlot(store(), gone);
    rmSync(gone.root, { recursive: true });
    const leftover: SlotStore = {
      ...store(),
      hasResources: (namespace) => Promise.resolve(namespace === 'gwlab-1'),
    };
    expect(await claimSlot(leftover, worktree('next'))).toBe(2);
  });

  it('登録がなくて残りがあれば、主 worktree は失敗し、ほかはその slot を飛ばす', async () => {
    await expect(claimSlot(store(true), worktree('main'))).rejects.toThrow('slot 0');
    const leftover: SlotStore = {
      ...store(),
      hasResources: (namespace) => Promise.resolve(namespace === 'gwlab-1'),
    };
    expect(await claimSlot(leftover, worktree('a'))).toBe(2);
  });

  it('自分の登録があれば、volume が残っていても続ける', async () => {
    await claimSlot(store(), worktree('main'));
    await claimSlot(store(), worktree('a'));
    expect(await claimSlot(store(true), worktree('main'))).toBe(0);
    expect(await claimSlot(store(true), worktree('a'))).toBe(1);
  });

  it('path がなくても git worktree の一覧にあれば、持ち主とみなす', async () => {
    const away = worktree('away');
    await claimSlot(store(), away);
    rmSync(away.root, { recursive: true });
    const next = { ...worktree('next'), listed: [away.root] };
    expect(await claimSlot(store(), next)).toBe(2);
  });

  it('lock がある slot は再利用せず、知らせる', async () => {
    const gone = worktree('gone');
    await claimSlot(store(), gone);
    rmSync(gone.root, { recursive: true });
    expect(lockSlot(slotsDir, 1)).not.toBeNull();
    expect(lockSlot(slotsDir, 1)).toBeNull();
    const messages: string[] = [];
    const logged = { ...store(), log: (message: string) => messages.push(message) };
    expect(await claimSlot(logged, worktree('next'))).toBe(2);
    expect(messages.join()).toContain('1.json.lock');
  });

  it('持ち主が変わった登録は消さない', async () => {
    const owner = worktree('a');
    await claimSlot(store(), owner);
    releaseSlot(slotsDir, 1, '/other');
    releaseSlot(slotsDir, 1, null);
    expect(slotOwner(slotsDir, 1)).toBe(owner.root);
    releaseSlot(slotsDir, 1, owner.root);
    expect(slotOwner(slotsDir, 1)).toBeNull();
  });

  it('読めない登録は使用中とみなす', async () => {
    mkdirSync(slotsDir);
    writeFileSync(join(slotsDir, '1.json'), '');
    expect(await claimSlot(store(), worktree('a'))).toBe(2);
  });

  it('空きがなければ失敗する', async () => {
    for (let i = 1; i <= 9; i += 1) await claimSlot(store(), worktree(`w${String(i)}`));
    await expect(claimSlot(store(), worktree('extra'))).rejects.toThrow('空いている slot');
  });

  it('別々の process が同時に取っても重ならない', async () => {
    const script = `
      const { claimSlot } = await import(process.argv[1]);
      const [root, slotsDir] = process.argv.slice(2);
      const store = { slotsDir, hasResources: async () => false, log: () => {} };
      console.log(await claimSlot(store, { root, mainRoot: '', slotsDir, listed: [] }));
    `;
    const module = new URL('./slot.ts', import.meta.url).href;
    const claimed = await Promise.all(
      Array.from({ length: 6 }, async (_, i) => {
        const { root } = worktree(`p${String(i)}`);
        const args = ['--input-type=module', '-e', script, module, root, slotsDir];
        const { stdout } = await promisify(execFile)(process.execPath, args);
        return Number(stdout);
      }),
    );
    expect(claimed.sort()).toEqual([1, 2, 3, 4, 5, 6]);
  }, 30_000);
});

describe('parseWorktreeList', () => {
  it('worktree の行だけを取り出す', () => {
    const porcelain = 'worktree /a\nHEAD 1\nbranch refs/heads/x\n\nworktree /b c\ndetached\n';
    expect(parseWorktreeList(porcelain)).toEqual(['/a', '/b c']);
  });
});

describe('ownedSlotMessage', () => {
  it('directory がないときだけ prune を案内する', () => {
    expect(ownedSlotMessage(1, '/nonexistent-gwlab')).toContain('git worktree prune');
    expect(ownedSlotMessage(1, tmpdir())).not.toContain('prune');
    expect(ownedSlotMessage(1, '')).not.toContain('prune');
  });
});
