// 別のテナントのデータを参照、変更できないことを、API ごとの case から確かめる。
// 機能は test/isolation/{機能}.ts に defineIsolationCases を default export する
import { createHash, randomUUID } from 'node:crypto';
import { permissionsOf } from '@groupware-lab/contract/common/permission';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import type { z } from 'zod';
import { createAuth, authRoutes, hashPassword } from '../../src/platform/auth/index.ts';
import { sessions } from '../../src/platform/auth/control-schema.ts';
import { systemClock } from '../../src/platform/clock/index.ts';
import type { AnyRoute } from '../../src/platform/http/define-route.ts';
import { createApp, type App, type Authenticator } from '../../src/platform/http/index.ts';
import { schemaFields, type SchemaField } from '../../src/platform/http/schema-fields.ts';
import { withUser, type UserContext } from '../../src/platform/tenant/index.ts';
import type { TestCluster, TestTenant } from './cluster.ts';
import { silentLog, testContext } from './context.ts';

type RequestPart = 'params' | 'query' | 'json';
const requestParts: readonly RequestPart[] = ['params', 'query', 'json'];
type RequestValues = Partial<Record<RequestPart, unknown>>;

type RequestOf<R extends AnyRoute> = {
  [K in keyof R['request']]: R['request'][K] extends z.ZodType ? z.input<R['request'][K]> : never;
};

export interface IsolationCases {
  readonly setup: (ctx: UserContext) => Promise<unknown>;
  readonly cases: readonly {
    readonly route: AnyRoute;
    request(data: unknown): RequestValues;
  }[];
}

export function defineIsolationCases<Data, const Routes extends readonly AnyRoute[]>(definition: {
  /** 1 つのテナントの中にデータを作り、request に使う値を返す。2 つのテナントで実行される */
  setup: (ctx: UserContext) => Promise<Data>;
  cases: {
    [K in keyof Routes]: {
      route: Routes[K];
      request: (data: NoInfer<Data>) => RequestOf<Routes[K]>;
    };
  };
}): IsolationCases {
  return definition;
}

const routeName = (route: AnyRoute) => `${route.method.toUpperCase()} ${route.path}`;

type RouteField = SchemaField & { readonly part: RequestPart };

function fieldsOf(route: AnyRoute): RouteField[] {
  return requestParts.flatMap((part) => {
    const schema = route.request[part];
    return schema ? schemaFields(schema).map((field) => ({ ...field, part })) : [];
  });
}

const fieldName = (part: RequestPart, path: readonly (string | number)[]) =>
  [part, ...path.map((key) => (typeof key === 'number' ? '[]' : key))]
    .join('.')
    .replaceAll('.[]', '[]');

/** 別のテナントの値に置き換えて確かめる項目。union の分岐が違えば、別の項目として数える */
interface Target extends RouteField {
  readonly label: string;
}

function uuidTargets(route: AnyRoute): Target[] {
  const targets: Target[] = [];
  for (const field of fieldsOf(route).filter((f) => f.kind === 'uuid')) {
    const branches = field.branches.map((b) => ` (union の分岐 ${String(b.index)})`).join('');
    const label = `${fieldName(field.part, field.path)}${branches}`;
    // pipe の前後など、同じ項目が複数回現れる
    if (!targets.some((t) => t.label === label)) targets.push({ ...field, label });
  }
  return targets;
}

// ID という名前でも、利用者が決める文字列のもの
const textIds: ReadonlySet<string> = new Set(['loginId']);

/** case の書き忘れと、UUID でない ID の項目を調べる */
function coverageFailures(
  routes: readonly AnyRoute[],
  definitions: readonly IsolationCases[],
  exempt: Readonly<Record<string, string>>,
): string[] {
  const failures: string[] = [];
  const tested = new Set(definitions.flatMap((d) => d.cases.map((c) => c.route)));
  const excluded = new Set<string>();

  for (const route of routes) {
    const name = routeName(route);
    if (route.access === 'public' || route.access === 'system_admin') {
      excluded.add(name);
      if (!exempt[name]) failures.push(`${name}: 対象外の一覧に理由がありません`);
      if (tested.has(route)) failures.push(`${name}: 対象外の route の case は実行できません`);
    } else if (!tested.has(route)) {
      failures.push(`${name}: case がありません`);
    }

    const fields = fieldsOf(route);
    const uuids = new Set(
      fields.filter((f) => f.kind === 'uuid').map((f) => fieldName(f.part, f.path)),
    );
    for (const { part, path, kind } of fields) {
      const key = path.findLast((segment) => segment !== '[]') ?? '';
      const field = fieldName(part, path);
      if (kind === 'string' && /^ids?$|Ids?$/.test(key) && !textIds.has(key) && !uuids.has(field)) {
        failures.push(`${name} ${field}: ID の項目は z.uuid() にしてください`);
      }
    }
  }
  for (const name of Object.keys(exempt)) {
    if (!excluded.has(name)) failures.push(`${name}: 対象外の一覧にある route がありません`);
  }
  for (const route of tested) {
    if (!routes.includes(route)) failures.push(`${routeName(route)}: 登録されていない route です`);
  }
  return [...new Set(failures)];
}

export type Keys = readonly (string | number)[];

const isObject = (value: unknown): value is Record<string | number, unknown> =>
  typeof value === 'object' && value !== null;

export function valueAt(value: unknown, keys: Keys): unknown {
  return keys.reduce((v, key) => (isObject(v) ? v[key] : undefined), value);
}

/** schema の path('[]' を含む)に当たる、値の中の場所 */
function locations(value: unknown, path: readonly string[]): Keys[] {
  const [head, ...rest] = path;
  if (head === undefined) return [[]];
  if (!isObject(value)) return [];
  const keys = head !== '[]' ? [head] : Array.isArray(value) ? [...value.keys()] : [];
  return keys.flatMap((key) => locations(value[key], rest).map((tail) => [key, ...tail]));
}

export function replaceAt(value: unknown, keys: Keys, replacement: unknown): unknown {
  const [head, ...rest] = keys;
  if (head === undefined) return replacement;
  const copy = (
    Array.isArray(value) ? [...(value as unknown[])] : { ...(value as object) }
  ) as Record<string | number, unknown>;
  copy[head] = replaceAt(copy[head], rest, replacement);
  return copy;
}

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 応答に現れてはいけないかを調べる値。短い文字列は偶然一致するので除く */
export function identifyingValues(value: unknown): string[] {
  if (typeof value === 'string') return value.length >= 8 ? [value.toLowerCase()] : [];
  return isObject(value) ? Object.values(value).flatMap(identifyingValues) : [];
}

/** 値の中の、文字列などの末端とその場所 */
export function leaves(value: unknown, keys: Keys = []): [Keys, unknown][] {
  if (!isObject(value)) return [[keys, value]];
  return Object.entries(value).flatMap(([key, child]) =>
    leaves(child, [...keys, Array.isArray(value) ? Number(key) : key]),
  );
}

/** public の全 table の内容の hash */
export async function snapshot(client: pg.Client): Promise<string> {
  const tables = await client.query<{ name: string }>(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const queries = tables.rows.map(
    ({ name }) =>
      `SELECT ${pg.escapeLiteral(name)} AS name, md5(string_agg(t::text, ',' ORDER BY t::text)) AS hash
       FROM public.${pg.escapeIdentifier(name)} AS t`,
  );
  if (queries.length === 0) return '';
  const result = await client.query<{ name: string; hash: string | null }>(
    `${queries.join(' UNION ALL ')} ORDER BY name`,
  );
  return JSON.stringify(result.rows);
}

async function send(app: App, route: AnyRoute, values: RequestValues, actor: Actor) {
  await actor.restoreSession();
  const { params, query, json } = values;
  const path = route.path.replace(/:([^/]+)/g, (_, name: string) =>
    encodeURIComponent(String(valueAt(params, [name]))),
  );
  const search = new URLSearchParams(
    Object.entries(isObject(query) ? query : {}).flatMap(([key, value]) =>
      [value]
        .flat()
        .flatMap((v): [string, string][] =>
          typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
            ? [[key, String(v)]]
            : [],
        ),
    ),
  );
  const response = await app.request(`${path}?${search.toString()}`, {
    method: route.method.toUpperCase(),
    headers: {
      cookie: actor.cookie,
      origin: appOrigin,
      ...(json !== undefined && { 'content-type': 'application/json' }),
    },
    ...(json !== undefined && { body: JSON.stringify(json) }),
  });
  return { status: response.status, body: (await response.text()).toLowerCase() };
}

export interface IsolationOptions {
  readonly routes: readonly AnyRoute[];
  readonly definitions: readonly IsolationCases[];
  readonly exempt: Readonly<Record<string, string>>;
}

/** case を実行するテナント。1 件目から 2 件目を参照、変更できないことを確かめる */
export type IsolationEnvironment = Pick<TestCluster, 'connections' | 'control'> & {
  readonly tenants: readonly TestTenant[];
};

interface Actor {
  readonly tenant: TestTenant;
  readonly ctx: UserContext;
  /** request の Cookie */
  readonly cookie: string;
  /** ログアウトの case の後も使えるように、session の行を作り直す */
  restoreSession(): Promise<unknown>;
}

const appOrigin = 'http://app.example';

/** 応答と DB の確認をして、失敗の説明を足す */
interface Expectation {
  readonly at: string;
  readonly statuses: (status: number) => boolean;
  readonly expected: string;
  /** 応答に現れてはいけない値 */
  readonly secrets: readonly string[];
  /** 変わってはいけない DB */
  readonly unchanged: readonly { readonly tenant: TestTenant; readonly label: string }[];
}

async function expectRequest(
  request: () => Promise<{ status: number; body: string }>,
  { at, statuses, expected, secrets, unchanged }: Expectation,
): Promise<string[]> {
  const snapshots = () => Promise.all(unchanged.map(({ tenant }) => snapshot(tenant.ops)));
  const before = await snapshots();
  const { status, body } = await request();
  const after = await snapshots();
  return [
    ...(statuses(status) ? [] : [`${at}、${expected} のはずが ${String(status)} です`]),
    ...(secrets.some((value) => body.includes(value))
      ? [`${at}、応答に別のテナントの値があります`]
      : []),
    ...unchanged.flatMap(({ label }, i) =>
      before[i] === after[i] ? [] : [`${at}、${label}の DB が変わりました`],
    ),
  ];
}

/** 2 件の request が認証を終えるまで待たせて、handler を重ねて実行させる */
function createGate() {
  let waiting: (() => void)[] | undefined;
  const open = () => {
    for (const resolve of waiting ?? []) resolve();
  };
  return {
    async pass() {
      const queue = waiting;
      if (!queue) return;
      await new Promise<void>((resolve) => {
        queue.push(resolve);
        if (queue.length === 2) open();
      });
    },
    async together<T>(first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> {
      waiting = [];
      try {
        // 認証の前に終わる request があっても、相手を待たせ続けない
        return await Promise.all([first().finally(open), second().finally(open)]);
      } finally {
        waiting = undefined;
      }
    },
  };
}

const concurrentRounds = 3;

/** A と B の正常な request を同時に送り、module に置いた context などの取り違えを見つける */
async function runConcurrently(
  { app, testCase, definition, a, b, gate }: CaseRun,
  writes: ReadonlyMap<Actor, boolean>,
): Promise<string[]> {
  const { route } = testCase;
  const at = `${routeName(route)} を 2 つのテナントで同時に送ると`;
  const seen = new Map([a, b].map((actor) => [actor, [actor.ctx.user.id, actor.tenant.id]]));
  const failures: string[] = [];

  for (let round = 0; round < concurrentRounds; round++) {
    const prepare = async (actor: Actor) => {
      const data = await definition.setup(actor.ctx);
      seen.get(actor)?.push(...identifyingValues(data));
      return testCase.request(data);
    };
    const requestA = await prepare(a);
    const requestB = await prepare(b);
    const snapshots = () => Promise.all([snapshot(a.tenant.ops), snapshot(b.tenant.ops)]);
    const before = await snapshots();
    const responses = await gate.together(
      () => send(app, route, requestA, a),
      () => send(app, route, requestB, b),
    );
    const after = await snapshots();

    const pairs: [Actor, Actor][] = [
      [a, b],
      [b, a],
    ];
    for (const [i, [who, other]] of pairs.entries()) {
      const { status, body } = responses[i] ?? { status: 0, body: '' };
      const own = new Set(seen.get(who));
      if (status < 200 || status >= 300) {
        failures.push(`${at}、2xx のはずが ${String(status)} です`);
      }
      if (seen.get(other)?.some((value) => !own.has(value) && body.includes(value))) {
        failures.push(`${at}、応答に別のテナントの値があります`);
      }
      // 書き込みが相手の DB に入ると、自分の DB は変わらない
      if (writes.get(who) && before[i] === after[i]) {
        failures.push(`${at}、自分のテナントの DB が変わりません`);
      }
    }
  }
  return failures;
}

interface CaseRun {
  readonly app: App;
  readonly gate: ReturnType<typeof createGate>;
  readonly testCase: IsolationCases['cases'][number];
  readonly definition: IsolationCases;
  readonly a: Actor;
  readonly b: Actor;
  /** 値を置き換えて確かめた項目の label */
  readonly tried: Set<string>;
}

async function runCase(run: CaseRun): Promise<string[]> {
  const { app, testCase, definition, a, b, tried } = run;
  const { route } = testCase;
  const name = routeName(route);
  const dataA = await definition.setup(a.ctx);
  const dataB = await definition.setup(b.ctx);
  const requestA = testCase.request(dataA);
  const requestB = testCase.request(dataB);

  const valuesA = identifyingValues(dataA);
  const valuesB = identifyingValues(dataB);
  const onlyB = valuesB.filter((value) => !valuesA.includes(value));
  if (onlyB.length === 0) {
    return [`${name}: setup が、テナントごとに違う値(ID か 8 文字以上の文字列)を返していません`];
  }
  const foreignTo = (other: Actor, theirs: readonly string[], own: readonly string[]) =>
    [...theirs, other.ctx.user.id, other.tenant.id].filter((value) => !own.includes(value));
  const secretsFromA = foreignTo(b, valuesB, valuesA);
  const secretsFromB = foreignTo(a, valuesA, valuesB);

  const failures: string[] = [];
  const targets = uuidTargets(route);
  const uuidNames = new Set(targets.map((t) => fieldName(t.part, t.path)));
  const setupIds = new Set(valuesA.filter((value) => uuidPattern.test(value)));
  for (const part of requestParts) {
    for (const [keys, value] of leaves(requestA[part])) {
      const field = fieldName(part, keys);
      const text = typeof value === 'string' ? value.toLowerCase() : '';
      // 'post:{id}' のように、ID を含む文字列も受け取らせない
      if (!uuidNames.has(field) && [...setupIds].some((id) => text.includes(id))) {
        failures.push(`${name} ${field}: ID を受け取る項目は z.uuid() にしてください`);
      }
    }
  }

  const attacks: { label: string; values: RequestValues }[] = [];
  for (const { part, path, branches, label } of targets) {
    for (const keys of locations(requestA[part], path)) {
      const mine = valueAt(requestA[part], keys);
      if (typeof mine !== 'string' || !uuidPattern.test(mine)) continue;
      // union は、値がその選択肢に合うときだけ、その分岐を確かめたことになる
      const matches = await Promise.all(
        branches.map(async (branch) => {
          const value = valueAt(requestA[part], keys.slice(0, branch.path.length));
          const results = await Promise.all(
            branch.options.map((option) => (option as z.ZodType).safeParseAsync(value)),
          );
          if (results.filter((result) => result.success).length > 1) {
            failures.push(
              `${name} ${label}: 値が union の複数の選択肢に合います。z.discriminatedUnion を使ってください`,
            );
          }
          return results[branch.index - 1]?.success === true;
        }),
      );
      if (matches.includes(false)) continue;
      const theirs = valueAt(requestB[part], keys);
      if (typeof theirs !== 'string' || theirs === mine) {
        failures.push(`${name} ${label}: setup で作った、テナントごとに違う値を使ってください`);
        continue;
      }
      tried.add(label);
      const values = { ...requestA, [part]: replaceAt(requestA[part], keys, theirs) };
      attacks.push({ label, values });
    }
  }

  const attack = async (when: string, expected: string, statuses: (status: number) => boolean) => {
    for (const { label, values } of attacks) {
      failures.push(
        ...(await expectRequest(() => send(app, route, values, a), {
          at: `${name} ${label} を別のテナントの値にすると${when}`,
          statuses,
          expected,
          secrets: secretsFromA,
          unchanged: [
            { tenant: a.tenant, label: '自分のテナント' },
            { tenant: b.tenant, label: '別のテナント' },
          ],
        })),
      );
    }
  };
  // 正常の request も成功することを確かめ、path の誤りなどで常に 404 になる case を見つける
  const writes = new Map<Actor, boolean>();
  const normal = async (who: Actor, other: Actor, values: RequestValues, secrets: string[]) => {
    const before = await snapshot(who.tenant.ops);
    failures.push(
      ...(await expectRequest(() => send(app, route, values, who), {
        at: `${name} の${who === a ? '' : 'もう一方のテナントの'}正常な request で`,
        statuses: (status) => status >= 200 && status < 300,
        expected: '2xx',
        secrets,
        unchanged: [{ tenant: other.tenant, label: '別のテナント' }],
      })),
    );
    writes.set(who, (await snapshot(who.tenant.ops)) !== before);
  };

  await attack('', '404 か 400', (status) => status === 404 || status === 400);
  await normal(a, b, requestA, secretsFromA);
  await normal(b, a, requestB, secretsFromB);
  // 正常の request で残した接続や cache が、次の request に使われないか
  // 状態が変わった後は、正しい実装でも 409 などになる
  await attack('(正常な request の後)', '4xx', (status) => status >= 400 && status < 500);
  failures.push(...(await runConcurrently(run, writes)));
  return failures;
}

async function runCases(
  { routes, definitions }: IsolationOptions,
  { connections, control, tenants }: IsolationEnvironment,
): Promise<string[]> {
  const [tenantA, tenantB] = tenants;
  if (!tenantA || !tenantB) throw new Error('テナントが 2 件必要です');

  // 本物の createAuth でログインした cookie で認証する
  const auth = createAuth({ control, loginControl: control, connections });
  const serve = (served: readonly AnyRoute[], authenticator: Authenticator) =>
    createApp({
      routes: served,
      authenticator,
      clock: systemClock,
      log: silentLog,
      appOrigin,
      trustedProxyHops: 0,
    });
  const loginApp = serve(authRoutes, auth);
  const password = randomUUID();
  const passwordHash = await hashPassword(password);

  const actor = async (tenant: TestTenant): Promise<Actor> => {
    const userId = randomUUID();
    const loginId = `u-${userId}`;
    await tenant.ops.query(
      `INSERT INTO users (id, login_id, display_name, email) VALUES ($1, $2, $3, $4)`,
      [userId, loginId, `name-${randomUUID()}`, `${loginId}@test.example`],
    );
    await tenant.ops.query(
      `INSERT INTO user_credentials (user_id, password_hash, session_stamp) VALUES ($1, $2, $3)`,
      [userId, passwordHash, randomUUID()],
    );
    // すべての権限を持つロール。認証の結果は本物を使う
    await tenant.ops.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'tenant_admin')`, [
      userId,
    ]);
    const response = await loginApp.request('/api/auth/login', {
      method: 'POST',
      headers: { origin: appOrigin, 'content-type': 'application/json' },
      body: JSON.stringify({ tenantCode: tenant.code, loginId, password }),
    });
    const cookie = response.headers.get('set-cookie')?.split(';')[0] ?? '';
    const tokenHash = createHash('sha256')
      .update(cookie.split('=')[1] ?? '')
      .digest();
    const [session] = await control
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, tokenHash));
    if (!session) throw new Error(`ログインできません: ${String(response.status)}`);
    const ctx = withUser(await connections.open(tenant.id, testContext()), {
      id: userId,
      permissions: permissionsOf(['tenant_admin']),
    });
    return {
      tenant,
      ctx,
      cookie,
      restoreSession: async () => {
        await control.insert(sessions).values(session).onConflictDoNothing();
      },
    };
  };
  const gate = createGate();
  const app = serve(routes, {
    ...auth,
    // 認証は本物で、同時に送る request を重ねるための待ちだけを足す
    authenticateUser: async (credentials) => {
      const ctx = await auth.authenticateUser(credentials);
      await gate.pass();
      return ctx;
    },
  });

  const failures: string[] = [];
  const tried = new Map<AnyRoute, Set<string>>();
  for (const definition of definitions) {
    for (const testCase of definition.cases) {
      const { route } = testCase;
      if (!routes.includes(route)) continue;
      const triedLabels = tried.get(route) ?? new Set<string>();
      tried.set(route, triedLabels);
      // user を key にした cache が、ほかの case に影響しないように、毎回作る
      const [a, b] = [await actor(tenantA), await actor(tenantB)];
      failures.push(
        ...(await runCase({ app, gate, testCase, definition, a, b, tried: triedLabels })),
      );
    }
  }

  for (const [route, triedLabels] of tried) {
    for (const { label } of uuidTargets(route)) {
      if (!triedLabels.has(label)) {
        failures.push(`${routeName(route)} ${label}: この項目に値を入れる case がありません`);
      }
    }
  }
  return [...new Set(failures)];
}

/** 失敗の説明を返す。空なら合格。case がなければ environment は使わない */
export async function checkIsolation(
  options: IsolationOptions,
  environment: () => Promise<IsolationEnvironment>,
): Promise<string[]> {
  const failures = coverageFailures(options.routes, options.definitions, options.exempt);
  if (options.definitions.length === 0) return failures;
  return [...failures, ...(await runCases(options, await environment()))];
}
