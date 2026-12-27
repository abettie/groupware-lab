import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { appUrl, waitForApp } from './app-http.ts';
import { awsClient, type AwsClient } from './aws.ts';
import { createChecker, type Check } from './check.ts';
import type { SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { docker } from './docker.ts';
import type { Result } from './run.ts';
import { terraformOutputs } from './terraform.ts';
import { verifyProvisioning } from './verify-provision.ts';
import { publishedOnLoopbackOnly } from './verify.ts';

type Outputs = Awaited<ReturnType<typeof terraformOutputs>>;
type App = NonNullable<Outputs['app']>;
type Service = Pick<App, 'cluster_name' | 'service_name'>;

const get = (config: SlotConfig, path: string) =>
  fetch(`${appUrl(config)}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });

async function isPage(config: SlotConfig, path: string): Promise<boolean> {
  const response = await get(config, path);
  return (
    response.status === 200 &&
    response.headers.get('cache-control') === 'no-cache' &&
    (await response.text()).includes('<!doctype html>')
  );
}

async function hasSecurityHeaders(config: SlotConfig): Promise<boolean> {
  const { headers } = await get(config, '/');
  const csp = headers.get('content-security-policy') ?? '';
  return (
    ["default-src 'self'", "script-src 'self'", "frame-ancestors 'none'"].every((directive) =>
      csp.includes(directive),
    ) &&
    headers.get('x-content-type-options') === 'nosniff' &&
    headers.get('x-frame-options') === 'DENY' &&
    headers.has('strict-transport-security')
  );
}

async function assetsAreImmutable(config: SlotConfig): Promise<boolean> {
  const page = await (await get(config, '/')).text();
  const paths = page.match(/\/assets\/[^"']+/g) ?? [];
  const responses = await Promise.all(paths.map((path) => get(config, path)));
  return (
    responses.length > 0 &&
    responses.every(
      (response) =>
        response.status === 200 &&
        response.headers.get('cache-control') === 'public, max-age=31536000, immutable',
    )
  );
}

/** 実在しないテナントへのログイン。共通 DB まで届くと 401 になる */
async function loginStatus(config: SlotConfig, origin: string): Promise<number> {
  const response = await fetch(`${appUrl(config)}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    // 何回確認しても、ログイン ID の回数の制限に当たらないようにする
    body: JSON.stringify({
      tenantCode: 'no-such-tenant',
      loginId: `verify-${randomUUID()}`,
      password: 'not-a-password',
    }),
    signal: AbortSignal.timeout(10_000),
  });
  return response.status;
}

async function verifyHttp(config: SlotConfig, check: Check): Promise<void> {
  await check('ALB 経由の health check が 200', async () => {
    const response = await get(config, '/api/health');
    return response.status === 200 && response.headers.get('cache-control') === 'no-store';
  });
  await check('/ と深い link が画面を返す', async () => {
    return (await isPage(config, '/')) && (await isPage(config, '/schedule/1'));
  });
  await check('CSP などの header が付く', () => hasSecurityHeaders(config));
  await check('assets は長く cache させる', () => assetsAreImmutable(config));
  await check('未知の API と、ない asset は 404', async () => {
    const responses = await Promise.all(
      ['/api/unknown', '/assets/none.js'].map((path) => get(config, path)),
    );
    return responses.every((response) => response.status === 404);
  });
  await check('ALB 経由のログインは、画面の Origin だけを受け付ける', async () => {
    const statuses = await Promise.all(
      [appUrl(config), 'http://attacker.example'].map((origin) => loginStatus(config, origin)),
    );
    return statuses.join() === '401,403';
  });
}

async function runningTasks(aws: AwsClient, app: Service): Promise<string[]> {
  const stdout = await aws.must([
    ...['ecs', 'list-tasks', '--cluster', app.cluster_name, '--service-name', app.service_name],
    ...['--desired-status', 'RUNNING', '--output', 'json'],
  ]);
  return (JSON.parse(stdout) as { taskArns: string[] }).taskArns;
}

/** task のコンテナの ID。ない場合は空文字 */
async function containerOf(config: SlotConfig, taskArn: string): Promise<string> {
  const id = taskArn.split('/').at(-1) ?? '';
  const stdout = await docker([
    ...['ps', '-q', '--filter', `label=floci_namespace=${config.namespace}`],
    ...['--filter', `label=io.floci.resource-id=${id}`],
  ]);
  return stdout.trim();
}

/** service の動いている task と、そのコンテナ */
async function taskOf(aws: AwsClient, config: SlotConfig, service: Service) {
  const [task = ''] = await runningTasks(aws, service);
  const container = task === '' ? '' : await containerOf(config, task);
  if (container === '')
    throw new Error(`${service.service_name} の task のコンテナが見つかりません`);
  return { task, container };
}

const inContainer = (container: string, script: string) =>
  docker(['exec', container, 'node', '-e', script]);

interface TaskCredentials {
  AccessKeyId: string;
  SecretAccessKey: string;
  Token: string;
}

/** task の中で、SDK と同じ場所から認証情報を取る */
const CREDENTIALS_SCRIPT = `
fetch('http://169.254.170.2' + process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI)
  .then((response) => response.text())
  .then((text) => process.stdout.write(text));
`;

/** task role の認証情報を、AWS CLI に渡す環境変数にする */
async function taskRoleEnv(container: string) {
  const credentials = JSON.parse(
    await inContainer(container, CREDENTIALS_SCRIPT),
  ) as TaskCredentials;
  return {
    AWS_ACCESS_KEY_ID: credentials.AccessKeyId,
    AWS_SECRET_ACCESS_KEY: credentials.SecretAccessKey,
    AWS_SESSION_TOKEN: credentials.Token,
  };
}

async function usesTaskRole(container: string): Promise<boolean> {
  const format = '{{range .Config.Env}}{{println .}}{{end}}';
  const lines = (await docker(['inspect', '-f', format, container])).split('\n');
  return (
    lines.every((line) => !/^AWS_(ACCESS_KEY_ID|SECRET_ACCESS_KEY)=/.test(line)) &&
    lines.some((line) => line.startsWith('AWS_CONTAINER_CREDENTIALS_'))
  );
}

const denied = (result: Result) =>
  result.code !== 0 && /AccessDenied|not authorized/.test(result.stderr);

async function verifyCredentials(
  aws: AwsClient,
  container: string,
  bucket: string,
  check: Check,
): Promise<void> {
  await check('task は test の認証情報を持たず、task role を使う', () => usesTaskRole(container));
  await check('task role には S3 の一覧の権限がない', async () => {
    const env = await taskRoleEnv(container);
    return denied(await aws.try(['s3api', 'list-objects-v2', '--bucket', bucket], env));
  });
}

const PROVISIONING_EVENT = {
  Source: 'groupware-lab',
  DetailType: 'tenant.provisioning_requested',
  Detail: '{}',
};

/** 指定がなければ、ops を起動する event を 1 件送る */
function putEvents(
  aws: AwsClient,
  env: Record<string, string>,
  entries: object[] = [PROVISIONING_EVENT],
) {
  return aws.try(['events', 'put-events', '--entries', JSON.stringify(entries)], env);
}

async function verifyProvisioningPermissions(
  aws: AwsClient,
  { api, worker }: { api: string; worker: string },
  { app, ops }: { app: App; ops: NonNullable<Outputs['ops']> },
  check: Check,
): Promise<void> {
  await check('worker の task role は、ops を起動する event だけを送れる', async () => {
    const env = await taskRoleEnv(worker);
    const sent = await putEvents(aws, env);
    return (
      sent.code === 0 &&
      (JSON.parse(sent.stdout) as { FailedEntryCount: number }).FailedEntryCount === 0
    );
  });
  await check('worker の task role は、ほかの event を混ぜても送れない', async () => {
    const env = await taskRoleEnv(worker);
    const otherSource = { ...PROVISIONING_EVENT, Source: 'other' };
    const otherType = { ...PROVISIONING_EVENT, DetailType: 'other' };
    for (const entries of [[otherSource], [otherType], [PROVISIONING_EVENT, otherSource]]) {
      if (!denied(await putEvents(aws, env, entries))) return false;
    }
    return true;
  });
  await check('worker の task role は ops の task を起動できない', async () => {
    const run = [
      ...['ecs', 'run-task', '--cluster', app.cluster_name, '--task-definition', ops.task_family],
      ...['--launch-type', 'FARGATE'],
    ];
    return denied(await aws.try(run, await taskRoleEnv(worker)));
  });
  await check('API の task role は event を送れない', async () => {
    return denied(await putEvents(aws, await taskRoleEnv(api)));
  });
}

async function verifyWorkerPermissions(
  aws: AwsClient,
  container: string,
  outputs: Outputs,
  temporary: string,
  check: Check,
): Promise<void> {
  const { files_bucket: bucket, mail_sender_address: from } = outputs;
  await check('worker は test の認証情報を持たず、task role を使う', () => usesTaskRole(container));
  await check('worker は起動して動き続けている', async () => {
    return (await docker(['logs', container])).includes('worker_started');
  });
  await check('worker の task role でメールを送れる', async () => {
    const content = { Simple: { Subject: { Data: 'verify' }, Body: { Text: { Data: 'verify' } } } };
    await aws.must(
      [
        ...['sesv2', 'send-email', '--from-email-address', from],
        ...['--destination', 'ToAddresses=verify@example.com'],
        ...['--content', JSON.stringify(content)],
      ],
      await taskRoleEnv(container),
    );
    return true;
  });
  await check('worker の task role はファイルを読めない', async () => {
    const object = ['--bucket', bucket, '--key', 'verify/worker/object'];
    const body = join(temporary, 'body');
    writeFileSync(body, 'verify');
    await aws.must(['s3api', 'put-object', ...object, '--body', body]);
    try {
      const get = ['s3api', 'get-object', ...object, join(temporary, 'downloaded')];
      return denied(await aws.try(get, await taskRoleEnv(container)));
    } finally {
      await aws.must(['s3api', 'delete-object', ...object]);
    }
  });
  await check('worker の task role は ops の password を読めない', async () => {
    const get = ['ssm', 'get-parameter', '--name', '/groupware-lab/ops/db-password'];
    return denied(await aws.try(get, await taskRoleEnv(container)));
  });
}

async function verifyContainer(name: string, container: string, check: Check): Promise<void> {
  await check(`${name} は root でない user、read-only、capability なし`, async () => {
    const format = '{{.HostConfig.ReadonlyRootfs}} {{.HostConfig.CapDrop}}';
    const settings = await docker(['inspect', '-f', format, container]);
    const uid = await inContainer(container, 'process.stdout.write(String(process.getuid()))');
    return settings.trim() === 'true [ALL]' && uid !== '0';
  });
}

async function verifyTargets(aws: AwsClient, app: App, check: Check): Promise<void> {
  const query = async (args: string[]) =>
    (await aws.must(['elbv2', ...args, '--output', 'text'])).trim();
  await check('ALB からコンテナまでが HTTPS で、target が healthy', async () => {
    const protocol = await query([
      ...['describe-target-groups', '--target-group-arns', app.target_group_arn],
      ...['--query', 'TargetGroups[0].Protocol'],
    ]);
    // task が入れ替わった直後は、まだ healthy でないことがある
    const deadline = performance.now() + 60_000;
    while (protocol === 'HTTPS' && performance.now() < deadline) {
      const states = await query([
        ...['describe-target-health', '--target-group-arn', app.target_group_arn],
        ...['--query', 'TargetHealthDescriptions[].TargetHealth.State'],
      ]);
      if (states.split(/\s+/).includes('healthy')) return true;
      await sleep(1_000);
    }
    return false;
  });
}

async function replaced(
  aws: AwsClient,
  config: SlotConfig,
  app: App,
  stopped: string,
): Promise<boolean> {
  const deadline = performance.now() + 120_000;
  while (performance.now() < deadline) {
    const [task] = (await runningTasks(aws, app)).filter((arn) => arn !== stopped);
    if (task !== undefined && (await containerOf(config, task)) !== '') {
      await waitForApp(config);
      return true;
    }
    await sleep(1_000);
  }
  return false;
}

export async function verifyApp(context: Context, config: SlotConfig): Promise<number> {
  const outputs = await terraformOutputs(context, config);
  const { app, worker, ops, files_bucket: bucket } = outputs;
  if (!app || !worker || !ops) throw new Error('先に npm run local -- app を実行してください');
  const aws = awsClient(context, config);
  const { check, exitCode } = createChecker();
  await verifyHttp(config, check);
  await verifyTargets(aws, app, check);
  const { task, container } = await taskOf(aws, config, app);
  await verifyCredentials(aws, container, bucket, check);
  await verifyContainer('API', container, check);
  const workerTask = await taskOf(aws, config, worker);
  const temporary = mkdtempSync(join(tmpdir(), 'gwlab-verify-'));
  try {
    await verifyWorkerPermissions(aws, workerTask.container, outputs, temporary, check);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  await verifyContainer('worker', workerTask.container, check);
  const containers = { api: container, worker: workerTask.container };
  await verifyProvisioningPermissions(aws, containers, { app, ops }, check);
  await verifyProvisioning(context, config, check);
  await check('公開している port はすべて 127.0.0.1', () => publishedOnLoopbackOnly(config));
  await check('task を止めると作り直される', async () => {
    await aws.must(['ecs', 'stop-task', '--cluster', app.cluster_name, '--task', task]);
    return replaced(aws, config, app, task);
  });
  return exitCode();
}
