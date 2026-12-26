import { join } from 'node:path';
import type { SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { docker, dockerArgs } from './docker.ts';
import { dockerEnv } from './env.ts';
import { capture, inherit } from './run.ts';

const BUILD_TIMEOUT_MS = 600_000;

export const appRepository = (config: SlotConfig) => `${config.namespace}-app`;

/** 中身が同じ image は同じ tag にして、task の入れ替えを起こさない */
export function imageTag(config: SlotConfig, imageId: string): string {
  const digest = /^sha256:([0-9a-f]{64})$/.exec(imageId.trim())?.[1];
  if (digest === undefined) throw new Error('image の ID を読み取れません');
  return `${appRepository(config)}:${digest.slice(0, 12)}`;
}

export async function buildAppImage(context: Context, config: SlotConfig): Promise<string> {
  const { root } = context.paths;
  // tag のない build の結果は残らないことがあるので、仮の tag を付ける
  const building = `${appRepository(config)}:build`;
  // provenance には時刻が入り、ID が毎回変わる
  const args = ['build', '--provenance=false', '-t', building];
  const code = await inherit(
    'docker',
    dockerArgs([...args, '-f', join(root, 'apps/server/Dockerfile'), root]),
    { env: dockerEnv(process.env), timeoutMs: BUILD_TIMEOUT_MS },
  );
  if (code !== 0) throw new Error('image の build に失敗しました');
  const tag = imageTag(config, await docker(['image', 'inspect', '-f', '{{.Id}}', building]));
  await docker(['tag', building, tag]);
  await docker(['image', 'rm', building]);
  return tag;
}

/** 自分の slot の image を、keep を除いて消す */
export async function removeAppImages(config: SlotConfig, keep?: string): Promise<void> {
  const listed = await docker([
    ...['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}'],
    appRepository(config),
  ]);
  for (const image of listed.split('\n').filter((line) => line !== '' && line !== keep)) {
    // 停止中のコンテナが使っている image は消せないので、次の機会に消す
    const result = await capture('docker', dockerArgs(['image', 'rm', image]), {
      env: dockerEnv(process.env),
      timeoutMs: 60_000,
    });
    if (result.code !== 0) console.log(`${image} は使用中なので残します`);
  }
}
