// 別のテナントのデータを参照、変更できないことを、API ごとの case から確かめる。
// 機能は test/isolation/{機能}.ts に defineIsolationCases を default export する
import { randomUUID } from 'node:crypto';
import { permissions } from '@groupware-lab/contract/common/permission';
import pg from 'pg';
import type { z } from 'zod';
import { systemClock } from '../../src/platform/clock/index.ts';
import type { AnyRoute } from '../../src/platform/http/define-route.ts';
import { createApp, type App, type Authenticator } from '../../src/platform/http/index.ts';
import { schemaFields } from '../../src/platform/http/schema-fields.ts';
import { withUser, type UserContext } from '../../src/platform/tenant/index.ts';
import type { TestCluster, TestTenant } from './cluster.ts';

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

function fieldsOf(route: AnyRoute) {
  return requestParts.flatMap((part) => {
    const schema = route.request[part];
    return schema ? schemaFields(schema).map((field) => ({ ...field, part })) : [];
  });
}

const fieldName = (part: RequestPart, path: readonly string[]) =>
  [part, ...path].join('.').replaceAll('.[]', '[]');

function uuidFields(route: AnyRoute) {
  const fields = fieldsOf(route).filter((field) => field.kind === 'uuid');
  return [...new Map(fields.map((f) => [fieldName(f.part, f.path), f])).entries()];
}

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
    const uuids = new Set(uuidFields(route).map(([field]) => field));
    for (const { part, path, kind } of fields) {
      const key = path.findLast((segment) => segment !== '[]') ?? '';
      const field = fieldName(part, path);
      if (kind === 'string' && /^ids?$|Ids?$/.test(key) && !uuids.has(field)) {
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

type Keys = readonly (string | number)[];

const isObject = (value: unknown): value is Record<string | number, unknown> =>
  typeof value === 'object' && value !== null;

function valueAt(value: unknown, keys: Keys): unknown {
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

function replaceAt(value: unknown, keys: Keys, replacement: unknown): unknown {
  const [head, ...rest] = keys;
  if (head === undefined) return replacement;
  const copy = (
    Array.isArray(value) ? [...(value as unknown[])] : { ...(value as object) }
  ) as Record<string | number, unknown>;
  copy[head] = replaceAt(copy[head], rest, replacement);
  return copy;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 応答に現れてはいけないかを調べる値。短い文字列は偶然一致するので除く */
function identifyingValues(value: unknown): string[] {
  if (typeof value === 'string') return value.length >= 8 ? [value.toLowerCase()] : [];
  return isObject(value) ? Object.values(value).flatMap(identifyingValues) : [];
}

/** public の全 table の内容の hash */
async function snapshot(client: pg.Client): Promise<string> {
  const tables = await client.query<{ name: string }>(
    `SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`,
  );
  const hashes: string[] = [];
  for (const { name } of tables.rows) {
    const result = await client.query<{ hash: string | null }>(
      `SELECT md5(string_agg(t::text, ',' ORDER BY t::text)) AS hash
       FROM public.${pg.escapeIdentifier(name)} AS t`,
    );
    hashes.push(`${name}:${result.rows[0]?.hash ?? ''}`);
  }
  return hashes.join();
}

async function send(app: App, route: AnyRoute, values: RequestValues, token: string) {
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
      'x-test-token': token,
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
export type IsolationEnvironment = Pick<TestCluster, 'connections'> & {
  readonly tenants: readonly TestTenant[];
};

async function runCases(
  { routes, definitions }: IsolationOptions,
  { connections, tenants }: IsolationEnvironment,
): Promise<string[]> {
  const [tenantA, tenantB] = tenants;
  if (!tenantA || !tenantB) throw new Error('テナントが 2 件必要です');

  const users = new Map<string, { tenant: TestTenant; user: UserContext['user'] }>(
    [tenantA, tenantB].map((tenant) => [
      randomUUID(),
      { tenant, user: { id: randomUUID(), permissions: new Set(permissions) } },
    ]),
  );
  const [tokenA = '', tokenB = ''] = users.keys();
  const context = async (token: string, now: Date) => {
    const entry = users.get(token);
    return entry && withUser(await connections.open(entry.tenant.id, now), entry.user);
  };
  const authenticator: Authenticator = {
    authenticateUser: ({ headers, now }) => context(headers.get('x-test-token') ?? '', now),
    authenticateSystem: () => Promise.resolve(undefined),
  };
  const app = createApp({
    routes,
    authenticator,
    clock: () => systemClock(),
    onError: () => undefined,
  });

  const failures: string[] = [];
  const tried = new Map<AnyRoute, Set<string>>();

  for (const definition of definitions) {
    for (const testCase of definition.cases) {
      const { route } = testCase;
      if (!routes.includes(route)) continue;
      const name = routeName(route);
      const triedFields = tried.get(route) ?? new Set<string>();
      tried.set(route, triedFields);

      const ctxA = await context(tokenA, systemClock());
      const ctxB = await context(tokenB, systemClock());
      if (!ctxA || !ctxB) throw new Error('context を作れません');
      const dataA = await definition.setup(ctxA);
      const dataB = await definition.setup(ctxB);
      const requestA = testCase.request(dataA);
      const requestB = testCase.request(dataB);
      const own = new Set(identifyingValues(dataA));
      const foreign = identifyingValues([dataB, ctxB.user.id, tenantB.id]).filter(
        (value) => !own.has(value),
      );
      const leaks = (body: string) => foreign.some((value) => body.includes(value));

      for (const [field, { part, path }] of uuidFields(route)) {
        for (const keys of locations(requestA[part], path)) {
          const mine = valueAt(requestA[part], keys);
          if (typeof mine !== 'string' || !uuidPattern.test(mine)) continue;
          const theirs = valueAt(requestB[part], keys);
          if (typeof theirs !== 'string' || theirs === mine) {
            failures.push(`${name} ${field}: setup で作った、テナントごとに違う値を使ってください`);
            continue;
          }
          triedFields.add(field);
          const before = [await snapshot(tenantA.ops), await snapshot(tenantB.ops)];
          const attack = { ...requestA, [part]: replaceAt(requestA[part], keys, theirs) };
          const { status, body } = await send(app, route, attack, tokenA);
          const at = `${name} ${field} を別のテナントの値にすると`;
          if (status !== 404 && status !== 400) {
            failures.push(`${at}、404 か 400 のはずが ${String(status)} です`);
          }
          if (leaks(body)) failures.push(`${at}、応答に別のテナントの値があります`);
          if ((await snapshot(tenantA.ops)) !== before[0]) {
            failures.push(`${at}、自分のテナントの DB が変わりました`);
          }
          if ((await snapshot(tenantB.ops)) !== before[1]) {
            failures.push(`${at}、別のテナントの DB が変わりました`);
          }
        }
      }

      // 正常の request も成功することを確かめ、path の誤りなどで常に 404 になる case を見つける
      const before = await snapshot(tenantB.ops);
      const { status, body } = await send(app, route, requestA, tokenA);
      const at = `${name} の正常な request で`;
      if (status < 200 || status >= 300) {
        failures.push(`${at}、2xx のはずが ${String(status)} です`);
      }
      if (leaks(body)) failures.push(`${at}、応答に別のテナントの値があります`);
      if ((await snapshot(tenantB.ops)) !== before) {
        failures.push(`${at}、別のテナントの DB が変わりました`);
      }
    }
  }

  for (const [route, triedFields] of tried) {
    for (const [field] of uuidFields(route)) {
      if (!triedFields.has(field)) {
        failures.push(`${routeName(route)} ${field}: この項目に値を入れる case がありません`);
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
