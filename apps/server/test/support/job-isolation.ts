// job が別のテナントのデータを参照、変更できないことを、job ごとの case から確かめる。
// 機能は test/isolation/jobs/{機能}.ts に defineJobIsolationCases を default export する
import { randomUUID } from 'node:crypto';
import { permissions } from '@groupware-lab/contract/common/permission';
import type { TenantJobHandler } from '../../src/platform/jobs/index.ts';
import type { JobFields, JobInput } from '../../src/platform/jobs/define.ts';
import { runTenantJob } from '../../src/platform/jobs/run.ts';
import { renderMail, type Mailer } from '../../src/platform/mail/index.ts';
import { withUser, type TenantContext, type UserContext } from '../../src/platform/tenant/index.ts';
import type { TestTenant } from './cluster.ts';
import { testContext } from './context.ts';
import {
  identifyingValues,
  leaves,
  replaceAt,
  snapshot,
  uuidPattern,
  valueAt,
  type IsolationEnvironment,
} from './isolation.ts';

export interface JobIsolationCases {
  readonly setup: (ctx: UserContext) => Promise<unknown>;
  readonly cases: readonly {
    readonly handler: TenantJobHandler;
    data(setup: unknown): unknown;
  }[];
}

type FieldsOf<H> = H extends TenantJobHandler<infer F> ? F : JobFields;

export function defineJobIsolationCases<
  Data,
  const Handlers extends readonly TenantJobHandler[],
>(definition: {
  /** 1 つのテナントの中にデータを作り、job の data に使う値を返す。2 つのテナントで実行される */
  setup: (ctx: UserContext) => Promise<Data>;
  cases: {
    [K in keyof Handlers]: {
      handler: Handlers[K];
      data: (setup: NoInfer<Data>) => JobInput<FieldsOf<Handlers[K]>>;
    };
  };
}): JobIsolationCases {
  return definition;
}

export interface JobIsolationOptions {
  readonly handlers: readonly TenantJobHandler[];
  readonly definitions: readonly JobIsolationCases[];
}

const APP_ORIGIN = 'https://groupware.example.com';

interface Actor {
  readonly tenant: TestTenant;
  /** setup が使う */
  readonly ctx: UserContext;
  /** job の実行に使う。本番の worker と同じで、ログイン中の人はいない */
  readonly jobCtx: TenantContext;
}

/** 1 回実行し、失敗したかと、送ろうとしたメールを返す */
async function execute(handler: TenantJobHandler, actor: Actor, data: unknown) {
  const sent: string[] = [];
  const mailer: Mailer = {
    send: (message) => {
      sent.push(JSON.stringify(renderMail(message, APP_ORIGIN)).toLowerCase());
      return Promise.resolve();
    },
  };
  let error: unknown;
  try {
    await runTenantJob(handler, actor.jobCtx, data, {
      mailer,
      signal: new AbortController().signal,
    });
  } catch (caught) {
    error = caught ?? new Error('失敗しました');
  }
  return { error, mails: sent.join() };
}

async function runCase(
  testCase: JobIsolationCases['cases'][number],
  definition: JobIsolationCases,
  a: Actor,
  b: Actor,
): Promise<string[]> {
  const { handler } = testCase;
  const name = handler.job.name;
  const setupA = await definition.setup(a.ctx);
  const setupB = await definition.setup(b.ctx);
  const dataA = testCase.data(setupA);
  const dataB = testCase.data(setupB);
  const valuesA = identifyingValues(setupA);
  const valuesB = identifyingValues(setupB);
  if (valuesB.every((value) => valuesA.includes(value))) {
    return [`${name}: setup が、テナントごとに違う値(ID か 8 文字以上の文字列)を返していません`];
  }
  const foreign = (other: Actor, theirs: string[], own: string[]) =>
    [...theirs, other.ctx.user.id, other.tenant.id].filter((value) => !own.includes(value));
  const secretsFromA = foreign(b, valuesB, valuesA);
  const secretsFromB = foreign(a, valuesA, valuesB);

  const failures: string[] = [];
  const attacks: { label: string; data: unknown }[] = [];
  for (const [keys, mine] of leaves(dataA)) {
    if (typeof mine !== 'string' || !uuidPattern.test(mine)) continue;
    const label = keys.join('.');
    const theirs = valueAt(dataB, keys);
    if (typeof theirs !== 'string' || theirs === mine) {
      failures.push(`${name} ${label}: setup で作った、テナントごとに違う値を使ってください`);
      continue;
    }
    attacks.push({ label, data: replaceAt(dataA, keys, theirs) });
  }
  for (const [key, value] of Object.entries(dataA as Record<string, unknown>)) {
    if (Array.isArray(value) && value.length === 0) {
      failures.push(`${name} ${key}: 配列には 1 件以上の値を入れてください`);
    }
  }

  const unchanged = async (
    run: () => Promise<void>,
    targets: [string, TestTenant][],
    at: string,
  ) => {
    const snapshots = () => Promise.all(targets.map(([, tenant]) => snapshot(tenant.ops)));
    const before = await snapshots();
    await run();
    const after = await snapshots();
    for (const [i, [label]] of targets.entries()) {
      if (before[i] !== after[i]) failures.push(`${at}、${label}の DB が変わりました`);
    }
  };
  const checkMails = (mails: string, secrets: string[], at: string) => {
    if (secrets.some((value) => mails.includes(value))) {
      failures.push(`${at}、メールに別のテナントの値があります`);
    }
  };
  // 成功しても失敗してもよい。どちらの DB も変わらないことを確かめる
  const attack = async (when: string) => {
    for (const { label, data } of attacks) {
      const at = `${name} ${label} を別のテナントの値にすると${when}`;
      await unchanged(
        async () => {
          checkMails((await execute(handler, a, data)).mails, secretsFromA, at);
        },
        [
          ['自分のテナント', a.tenant],
          ['別のテナント', b.tenant],
        ],
        at,
      );
    }
  };
  const normal = async (who: Actor, other: Actor, data: unknown, secrets: string[]) => {
    const at = `${name} の${who === a ? '' : 'もう一方のテナントの'}正常な data で`;
    await unchanged(
      async () => {
        const { error, mails } = await execute(handler, who, data);
        if (error !== undefined) failures.push(`${at}、失敗しました`);
        checkMails(mails, secrets, at);
      },
      [['別のテナント', other.tenant]],
      at,
    );
  };

  await attack('');
  await normal(a, b, dataA, secretsFromA);
  await normal(b, a, dataB, secretsFromB);
  // 正常の実行で残した接続や cache が、次の実行に使われないか
  await attack('(正常な実行の後)');
  return failures;
}

/** 失敗の説明を返す。空なら合格。case がなければ environment は使わない */
export async function checkJobIsolation(
  { handlers, definitions }: JobIsolationOptions,
  environment: () => Promise<IsolationEnvironment>,
): Promise<string[]> {
  const cases = definitions.flatMap((definition) =>
    definition.cases.map((testCase) => ({ definition, testCase })),
  );
  const tested = new Set(cases.map(({ testCase }) => testCase.handler));
  const failures = [
    ...handlers
      .filter((handler) => !tested.has(handler))
      .map((handler) => `${handler.job.name}: case がありません`),
    ...[...tested]
      .filter((handler) => !handlers.includes(handler))
      .map((handler) => `${handler.job.name}: 登録されていない job です`),
  ];
  if (cases.length === 0) return failures;

  const { connections, tenants } = await environment();
  const [tenantA, tenantB] = tenants;
  if (!tenantA || !tenantB) throw new Error('テナントが 2 件必要です');
  const actor = async (tenant: TestTenant): Promise<Actor> => {
    const ctx = await connections.open(tenant.id, testContext());
    return {
      tenant,
      ctx: withUser(ctx, { id: randomUUID(), permissions: new Set(permissions) }),
      jobCtx: ctx,
    };
  };
  for (const { definition, testCase } of cases) {
    if (!handlers.includes(testCase.handler)) continue;
    const [a, b] = [await actor(tenantA), await actor(tenantB)];
    failures.push(...(await runCase(testCase, definition, a, b)));
  }
  return [...new Set(failures)];
}
