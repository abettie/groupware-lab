import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { removeAppImages } from './app-image.ts';
import { flociContainer, MAX_SLOT, slotConfig, type SlotConfig } from './config.ts';
import { ownSlot, type Context } from './context.ts';
import {
  composeWorkingDirs,
  docker,
  hasResources,
  inspectContainer,
  namespaceResources,
  type Kind,
} from './docker.ts';
import { assertOwnContainers } from './owner.ts';
import {
  hasOwner,
  lockedMessage,
  lockSlot,
  ownedSlotMessage,
  releaseSlot,
  slotOwner,
} from './slot.ts';

/** Floci が子を作り直さないように、Floci を先にする */
async function containersOf(config: SlotConfig): Promise<string[]> {
  const floci = flociContainer(config);
  const found = await namespaceResources(config.namespace, 'container');
  return found.sort((a, b) => Number(b === floci) - Number(a === floci));
}

export async function down(context: Context): Promise<void> {
  const config = ownSlot(context);
  if (config !== null) await assertOwnContainers(config.namespace, context.worktree.root);
  const names = config === null ? [] : await containersOf(config);
  for (const name of names) {
    try {
      await docker(['stop', name], 120_000);
    } catch (error) {
      // Floci は停止するときに子を消すことがある(データは volume に残る)
      if (await inspectContainer(name)) throw error;
    }
  }
  console.log(`${String(names.length)} 個のコンテナを停止しました(データは残ります)`);
}

const REMOVE_COMMANDS: [Kind, string[]][] = [
  ['container', ['rm', '-f', '-v']],
  ['volume', ['volume', 'rm']],
  ['network', ['network', 'rm']],
];

async function removeResources(config: SlotConfig): Promise<void> {
  for (const [kind, command] of REMOVE_COMMANDS) {
    const names =
      kind === 'container'
        ? await containersOf(config)
        : await namespaceResources(config.namespace, kind);
    for (const name of names) await docker([...command, name], 120_000);
  }
}

function removeFiles({ paths }: Context): void {
  const state = [paths.state, `${paths.state}.backup`];
  const lock = join(paths.localDir, '.terraform.tfstate.lock.info');
  const files = [...state, lock, paths.initMarker, paths.ca, paths.envFile, paths.opsFile];
  for (const file of files) rmSync(file, { force: true });
}

const USAGE = '使い方: npm run local -- destroy [--slot 0-9]';

function orphanSlot(args: string[]): SlotConfig {
  const [option, value = ''] = args;
  if (args.length !== 2 || option !== '--slot' || !/^\d$/.test(value) || Number(value) > MAX_SLOT) {
    throw new Error(USAGE);
  }
  return slotConfig(Number(value));
}

/** --slot は、持ち主のいない環境の片付けだけに使う */
async function assertOrphan({ worktree }: Context, config: SlotConfig, owner: string | null) {
  const { slot, namespace } = config;
  if (owner !== null && hasOwner(owner, worktree.listed)) {
    throw new Error(ownedSlotMessage(slot, owner));
  }
  const directories = await composeWorkingDirs(namespace);
  if (directories.some((directory) => hasOwner(directory, worktree.listed))) {
    throw new Error(`${namespace} は別の clone や worktree が使っています`);
  }
  if (owner === null && directories.length === 0 && (await hasResources(namespace))) {
    throw new Error(`${namespace} の持ち主を確かめられないので、手で確認して削除してください`);
  }
}

export async function destroy(context: Context, args: string[]): Promise<void> {
  const orphan = args.length > 0;
  const config = orphan ? orphanSlot(args) : ownSlot(context);
  if (config === null) {
    console.log(
      'この worktree の slot はないので、何も消していません' +
        '(worktree を移動した場合は list で番号を確かめて destroy --slot N)',
    );
    return;
  }
  const { slotsDir, root } = context.worktree;
  const unlock = lockSlot(slotsDir, config.slot);
  if (unlock === null) throw new Error(lockedMessage(slotsDir, config.slot));
  try {
    const owner = slotOwner(slotsDir, config.slot);
    if (orphan) {
      await assertOrphan(context, config, owner);
    } else {
      if (owner !== root) throw new Error('slot の持ち主が変わったので中断します');
      await assertOwnContainers(config.namespace, root);
    }
    await removeResources(config);
    await removeAppImages(config);
    if (!orphan) removeFiles(context);
    releaseSlot(slotsDir, config.slot, owner);
    console.log(`${config.namespace} を削除しました`);
  } finally {
    unlock();
  }
}

async function describeContainers(config: SlotConfig): Promise<string[]> {
  const names = await containersOf(config);
  return Promise.all(
    names.map(async (name) => {
      const info = await inspectContainer(name);
      return `  ${name}: ${info?.running === true ? '動作中' : '停止'}`;
    }),
  );
}

export async function status(context: Context): Promise<void> {
  const config = ownSlot(context);
  if (config === null) {
    console.log('slot はありません(npm run local -- up で起動します)');
    return;
  }
  const ports = [
    `Floci ${String(config.apiPort)}`,
    `RDS ${String(config.rdsPortBase)}-${String(config.rdsPortMax)}`,
    `ALB ${String(config.albHttpPort)}/${String(config.albHttpsPort)}`,
    `API ${String(config.appPort)}`,
    `画面 ${String(config.webPort)}`,
  ];
  console.log(`slot ${String(config.slot)} (${config.namespace})\nport: ${ports.join(', ')}`);
  const containers = await describeContainers(config);
  console.log(containers.length === 0 ? '  コンテナはありません' : containers.join('\n'));
}

export async function list(context: Context): Promise<void> {
  for (let slot = 0; slot <= MAX_SLOT; slot += 1) {
    const owner = slotOwner(context.worktree.slotsDir, slot);
    const config = slotConfig(slot);
    const count = (await containersOf(config)).length;
    if (owner === null && count === 0) continue;
    const stale = owner !== null && !hasOwner(owner, context.worktree.listed);
    const note = stale ? '(持ち主がいません)' : '';
    console.log(
      `slot ${String(slot)}: ${owner ?? '(登録なし)'}${note} コンテナ ${String(count)} 個`,
    );
  }
}
