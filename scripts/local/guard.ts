import {
  ACCOUNT_ID,
  composeImages,
  endpointOf,
  flociContainer,
  gatewayContainer,
  type SlotConfig,
} from './config.ts';
import type { Context } from './context.ts';
import { composeWorkingDirs, inspectContainer, type ContainerInfo } from './docker.ts';
import { awsEnv } from './env.ts';
import { capture } from './run.ts';

export interface Target {
  endpoint: string;
  apiPort: number;
  image: string;
  gatewayImage: string;
  version: string;
  root: string;
}

export interface Observed {
  container: ContainerInfo | null;
  gateway: ContainerInfo | null;
  workingDirs: string[];
  health: { status: number; body: string } | null;
}

/** gateway の待ち受けも、Floci の API と同じ番号にしている */
const API_PORT = '4566/tcp';

const apiBindings = (container: ContainerInfo) =>
  container.bindings.filter((binding) => binding.containerPort === API_PORT);

function containerProblems(name: string, image: string, container: ContainerInfo | null) {
  if (container?.running !== true) {
    return [`${name} のコンテナが動いていません(npm run local -- up)`];
  }
  return container.image === image ? [] : [`${name} の image が compose.yaml と違います`];
}

function publishProblems(apiPort: number, { container, gateway }: Observed): string[] {
  const problems: string[] = [];
  if (container?.running === true && apiBindings(container).length > 0) {
    problems.push('Floci の API が gateway を通さずに公開されています');
  }
  if (gateway?.running === true) {
    const published = apiBindings(gateway);
    const expected = String(apiPort);
    if (
      published.length === 0 ||
      !published.every((b) => b.hostIp === '127.0.0.1' && b.hostPort === expected)
    ) {
      problems.push('gateway が 127.0.0.1 の自分の port に公開されていません');
    }
  }
  return problems;
}

function healthVersion(body: string): unknown {
  try {
    return (JSON.parse(body) as { version?: unknown } | null)?.version;
  } catch {
    return undefined;
  }
}

/** AWS の API を呼ぶ前に確かめること */
export function targetProblems(target: Target, observed: Observed): string[] {
  const problems: string[] = [];
  if (target.endpoint !== `http://127.0.0.1:${String(target.apiPort)}`) {
    problems.push('endpoint が自分の slot の 127.0.0.1 の port ではありません');
  }
  if (observed.workingDirs.some((directory) => directory !== target.root)) {
    problems.push('別の場所(clone や worktree)で起動したコンテナです');
  }
  const { container, gateway, health } = observed;
  problems.push(
    ...containerProblems('Floci', target.image, container),
    ...containerProblems('gateway', target.gatewayImage, gateway),
    ...publishProblems(target.apiPort, observed),
  );
  if (health?.status !== 200 || healthVersion(health.body) !== target.version) {
    problems.push('/_floci/health が期待した Floci の応答ではありません');
  }
  return problems;
}

export function accountProblems(account: unknown): string[] {
  return account === ACCOUNT_ID ? [] : [`AWS のアカウントが ${ACCOUNT_ID} ではありません`];
}

export async function fetchHealth(endpoint: string): Promise<Observed['health']> {
  try {
    const response = await fetch(`${endpoint}/_floci/health`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5_000),
    });
    return { status: response.status, body: await response.text() };
  } catch {
    return null;
  }
}

async function callerAccount(context: Context, config: SlotConfig): Promise<unknown> {
  const result = await capture('aws', ['sts', 'get-caller-identity', '--output', 'json'], {
    env: awsEnv(process.env, context.paths.home, endpointOf(config)),
    timeoutMs: 60_000,
  });
  if (result.code !== 0) return undefined;
  return (JSON.parse(result.stdout) as { Account?: unknown }).Account;
}

function assertNone(problems: string[]): void {
  if (problems.length > 0) {
    throw new Error(`接続先を確認できないので中断します\n- ${problems.join('\n- ')}`);
  }
}

export async function guard(context: Context, config: SlotConfig): Promise<void> {
  const images = composeImages(context.paths.compose);
  const endpoint = endpointOf(config);
  const target = {
    endpoint,
    apiPort: config.apiPort,
    image: images.floci,
    gatewayImage: images.gateway,
    version: images.flociVersion,
    root: context.worktree.root,
  };
  assertNone(
    targetProblems(target, {
      container: await inspectContainer(flociContainer(config)),
      gateway: await inspectContainer(gatewayContainer(config)),
      workingDirs: await composeWorkingDirs(config.namespace),
      health: await fetchHealth(endpoint),
    }),
  );
  assertNone(accountProblems(await callerAccount(context, config)));
}
