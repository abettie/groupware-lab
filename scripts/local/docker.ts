import { randomBytes } from 'node:crypto';
import { dockerEnv, type Env } from './env.ts';
import { capture, mustCapture, type Result } from './run.ts';

const TIMEOUT_MS = 30_000;

export const dockerArgs = (args: string[]) => ['--context', 'default', ...args];

export const docker = (args: string[], timeoutMs = TIMEOUT_MS) =>
  mustCapture('docker', dockerArgs(args), { env: dockerEnv(process.env), timeoutMs });

const lines = (text: string) => text.split('\n').filter((line) => line !== '');

export type Kind = 'container' | 'volume' | 'network';

const LIST_COMMANDS: Record<Kind, string[]> = {
  container: ['ps', '-a', '--format', '{{.Names}}'],
  volume: ['volume', 'ls', '--format', '{{.Name}}'],
  network: ['network', 'ls', '--format', '{{.Name}}'],
};

/** Floci が作った子(floci_namespace)と、compose が作ったものを集める */
export async function namespaceResources(namespace: string, kind: Kind): Promise<string[]> {
  const labels = [`floci_namespace=${namespace}`, `com.docker.compose.project=${namespace}`];
  const found = await Promise.all(
    labels.map((label) => docker([...LIST_COMMANDS[kind], '--filter', `label=${label}`])),
  );
  return [...new Set(found.flatMap(lines))];
}

/** compose が作ったコンテナの、起動した場所 */
export async function composeWorkingDirs(namespace: string): Promise<string[]> {
  const format = '{{.Names}}\t{{.Label "com.docker.compose.project.working_dir"}}';
  const filter = `label=com.docker.compose.project=${namespace}`;
  const found = await docker(['ps', '-a', '--format', format, '--filter', filter]);
  return lines(found).map((line) => line.split('\t')[1] ?? '');
}

export async function hasResources(namespace: string): Promise<boolean> {
  const containers = await namespaceResources(namespace, 'container');
  const volumes = await namespaceResources(namespace, 'volume');
  return containers.length > 0 || volumes.length > 0;
}

export interface Binding {
  containerPort: string;
  hostIp: string;
  hostPort: string;
}

export interface ContainerInfo {
  running: boolean;
  image: string;
  bindings: Binding[];
}

interface Inspected {
  State: { Running: boolean };
  Config: { Image: string };
  NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[] | null> | null };
}

export async function inspectContainer(name: string): Promise<ContainerInfo | null> {
  const result = await capture('docker', dockerArgs(['container', 'inspect', name]), {
    env: dockerEnv(process.env),
    timeoutMs: TIMEOUT_MS,
  });
  if (result.code !== 0) return null;
  const [data] = JSON.parse(result.stdout) as Inspected[];
  if (data === undefined) return null;
  return {
    running: data.State.Running,
    image: data.Config.Image,
    bindings: Object.entries(data.NetworkSettings.Ports ?? {}).flatMap(([containerPort, hosts]) =>
      (hosts ?? []).map(({ HostIp, HostPort }) => ({
        containerPort,
        hostIp: HostIp,
        hostPort: HostPort,
      })),
    ),
  };
}

export interface RunSpec {
  namespace: string;
  image: string;
  volumes: string[];
  /** 値は command の引数に出さず、docker の client の環境で渡す */
  env: Env;
  command: string[];
}

export function runArgs(spec: RunSpec, name: string, flags: string[] = []): string[] {
  return dockerArgs([
    'run',
    '--rm',
    ...flags,
    '--name',
    name,
    '--label',
    `floci_namespace=${spec.namespace}`,
    '--network',
    `${spec.namespace}-net`,
    ...spec.volumes.flatMap((volume) => ['-v', volume]),
    ...Object.keys(spec.env).flatMap((key) => ['-e', key]),
    spec.image,
    ...spec.command,
  ]);
}

export const runName = (namespace: string) => `${namespace}-run-${randomBytes(4).toString('hex')}`;

/**
 * 副作用のない確認に使う。docker run の client は、まれにコンテナが消えた後も戻らないので、
 * timeout で止めて再試行する。
 */
export async function runContainer(spec: RunSpec, attempts = 3): Promise<Result> {
  for (let attempt = 1; ; attempt += 1) {
    const name = runName(spec.namespace);
    const result = await capture('docker', runArgs(spec, name), {
      env: dockerEnv(process.env, spec.env),
      timeoutMs: TIMEOUT_MS,
    });
    if (!result.timedOut) return result;
    // すでに消えていれば失敗するので、結果は見ない
    await capture('docker', dockerArgs(['rm', '-f', name]), {
      env: dockerEnv(process.env),
      timeoutMs: TIMEOUT_MS,
    });
    if (attempt >= attempts) return result;
  }
}
