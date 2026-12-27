// route を Hono に登録して実行する。/api の route を足してよいのはこの file だけ
import { toFieldErrorCode } from '@groupware-lab/contract/common/field-error';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import { recordedActions } from '../audit/index.ts';
import type { Clock } from '../clock/index.ts';
import type { Logger } from '../log/index.ts';
import {
  assertContext,
  assertSystemContext,
  createPublicContext,
  type PublicContext,
  type SystemContext,
  type UserContext,
} from '../tenant/index.ts';
import { readClientAddress } from './client-address.ts';
import { isDefinedRoute, type AnyRoute, type RouteContext } from './define-route.ts';
import { AppError, InvalidInputError, toAppError, type FieldError } from './error.ts';
import { createHostCookies, type HostCookies } from './host-cookies.ts';
import { schemaFields } from './schema-fields.ts';

interface Credentials {
  readonly cookies: HostCookies;
  /** この request の context の元。now などは、これを引き継ぐ */
  readonly context: PublicContext;
}

/** 認証の結果が、この request の context から作ったものであることを確かめる */
function assertSameRequest(ctx: PublicContext, context: PublicContext): void {
  // 前の request の context を使い回すと、ID と時刻が混ざる
  if (ctx.request !== context.request || ctx.now !== context.now) {
    throw new Error('認証の結果が、この request の context ではありません');
  }
}

/** 認証できなければ undefined を返す */
export interface Authenticator {
  /** handler と認証の前に、すべての request で呼ぶ */
  startRequest?(request: { readonly context: PublicContext; readonly cookies: HostCookies }): void;
  authenticateUser(credentials: Credentials): Promise<UserContext | undefined>;
  authenticateSystem(credentials: Credentials): Promise<SystemContext | undefined>;
}

export interface ServeOptions {
  readonly routes: readonly AnyRoute[];
  readonly authenticator: Authenticator;
  readonly clock: Clock;
  readonly log: Logger;
  /** 画面の origin。GET と HEAD 以外は、Origin がこの値と一致する request だけを受け付ける */
  readonly appOrigin: string;
  /** API の前にある、X-Forwarded-For に address を足す proxy の数 */
  readonly trustedProxyHops: number;
  /** 公開 API の本文の受信の期限。テストが短くする */
  readonly publicBodyTimeoutMs?: number;
}

const maxBodyBytes = 1024 * 1024;
/** 認証の前の body と、smallBody の route の body は小さくする */
const maxSmallBodyBytes = 16 * 1024;
/** 認証の前の request に、接続を長く持たせない */
const defaultPublicBodyTimeoutMs = 10_000;
const maxFieldErrors = 100;
/** 名前と値の組の数 */
const maxQueryEntries = 100;

function createContext({ clock, log, trustedProxyHops }: ServeOptions, c?: Context): PublicContext {
  const ipAddress = c ? readClientAddress(c, trustedProxyHops) : null;
  return createPublicContext({ now: clock(), log, ipAddress });
}

/** CSRF の対策。Host や X-Forwarded-Host は偽れるので、設定の値と比べる */
function assertOrigin(c: Context, { appOrigin }: ServeOptions): void {
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return;
  if (c.req.header('origin') !== appOrigin) throw new AppError('origin_mismatch');
}

async function authorize(
  route: AnyRoute,
  cookies: HostCookies,
  context: PublicContext,
  { authenticator }: ServeOptions,
): Promise<RouteContext> {
  const { access } = route;
  if (access === 'public') return context;
  if (access === 'system_admin') {
    const system = await authenticator.authenticateSystem({ cookies, context });
    if (!system) throw new AppError('unauthenticated');
    assertSystemContext(system);
    assertSameRequest(system, context);
    return system;
  }
  const ctx = await authenticator.authenticateUser({ cookies, context });
  if (!ctx) throw new AppError('unauthenticated');
  // 認証の実装が値を差し替えた context は使わない
  assertContext(ctx);
  assertSameRequest(ctx, context);
  if (access === 'signed_in') return ctx;
  // ここから先は必ず権限を調べる。知らない値は拒否になる
  if (!ctx.user.permissions.has(access.permission)) throw new AppError('forbidden');
  return ctx;
}

const invalidBody = () => new InvalidInputError([{ path: '', code: 'invalid' }]);

/** 本文を送り切らない request。接続を閉じる */
class BodyTimeoutError extends InvalidInputError {
  constructor() {
    super([{ path: '', code: 'invalid' }]);
  }
}

async function readJson(request: Request, maxBytes: number, timeoutMs?: number): Promise<unknown> {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json' || !request.body) throw invalidBody();

  // Content-Length は信用できないため、読みながら数える
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<never>((_, reject) => {
    if (timeoutMs === undefined) return;
    timer = setTimeout(() => {
      reject(new BodyTimeoutError());
    }, timeoutMs);
  });
  // cancel すると、応答を返す前に接続が切れるので、読むのをやめるだけにする
  const next = () => Promise.race([reader.read(), expired]);
  try {
    for (let read = await next(); !read.done; read = await next()) {
      size += read.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new AppError('payload_too_large');
      }
      chunks.push(read.value);
    }
  } finally {
    clearTimeout(timer);
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    return JSON.parse(text) as unknown;
  } catch {
    throw invalidBody();
  }
}

/** schema が配列だけを受け付ける、最上位の項目 */
function arrayKeys(schema: z.ZodType): Set<string> {
  const fields = schemaFields(schema);
  const single = new Set(fields.filter(({ path }) => path[1] !== '[]').map(({ path }) => path[0]));
  return new Set(fields.flatMap(({ path: [key] }) => (key && !single.has(key) ? [key] : [])));
}

/** 同じ名前が複数ある項目と、schema が配列の項目は配列にする */
function readQuery(url: string, arrays: ReadonlySet<string>): unknown {
  const entries = new Map<string, string[]>();
  let count = 0;
  for (const [key, value] of new URL(url).searchParams) {
    count += 1;
    if (count > maxQueryEntries) throw new InvalidInputError([{ path: '', code: 'too_many' }]);
    const values = entries.get(key);
    if (values) values.push(value);
    else entries.set(key, [value]);
  }
  // fromEntries は、__proto__ などの名前も自分の項目にする
  return Object.fromEntries(
    [...entries].map(([key, values]) => [
      key,
      values.length > 1 || arrays.has(key) ? values : values[0],
    ]),
  );
}

async function readInput(
  route: AnyRoute,
  c: Context,
  { publicBodyTimeoutMs = defaultPublicBodyTimeoutMs }: ServeOptions,
): Promise<Record<string, unknown>> {
  const { params, query, json } = route.request;
  const input: Record<string, unknown> = {};
  const fields: FieldError[] = [];
  const parse = async (key: string, schema: z.ZodType, value: unknown) => {
    const result = await schema.safeParseAsync(value, { reportInput: true });
    if (result.success) {
      input[key] = result.data;
      return;
    }
    for (const issue of result.error.issues) {
      fields.push({ path: issue.path.join('.'), code: toFieldErrorCode(issue) });
    }
  };
  if (params) await parse('params', params, c.req.param());
  if (query) await parse('query', query, readQuery(c.req.url, arrayKeys(query)));
  if (json) {
    const isPublic = route.access === 'public';
    const body = readJson(
      c.req.raw,
      isPublic || route.smallBody ? maxSmallBodyBytes : maxBodyBytes,
      isPublic ? publicBodyTimeoutMs : undefined,
    );
    await parse('json', json, await body);
  }
  if (fields.length > 0) throw new InvalidInputError(fields.slice(0, maxFieldErrors));
  return input;
}

/** 成功した処理の記録が、route の宣言のとおりであることを確かめる */
function assertAudited({ audit }: AnyRoute, request: PublicContext['request']): void {
  const recorded = [...recordedActions(request)];
  const declared: readonly string[] =
    audit === 'none' ? [] : 'actions' in audit ? audit.actions : audit;
  if (recorded.some((action) => !declared.includes(action))) {
    throw new Error('route の audit にない操作を記録しました');
  }
  if (Array.isArray(audit) && recorded.length === 0) {
    throw new Error('監査ログを記録していません');
  }
}

/** 1 つの request の、log に出す内容 */
interface Exchange {
  readonly c: Context;
  /** 定義の path。実際の path は、ID を含むので出さない */
  readonly path: string;
  readonly base: PublicContext;
  readonly startedAt: number;
  /** 認証の後は、テナントが分かる log にする */
  log: Logger;
}

const startExchange = (c: Context, path: string, base: PublicContext): Exchange => ({
  c,
  path,
  base,
  startedAt: performance.now(),
  log: base.log,
});

function finish(
  { c, path, startedAt, log }: Exchange,
  status: number,
  failure?: { error: unknown; code: string },
): void {
  const fields = {
    method: c.req.method,
    path,
    status,
    ...(failure && { code: failure.code }),
    durationMs: Math.round(performance.now() - startedAt),
  };
  if (status >= 500) log.error('request_failed', failure?.error, fields);
  // 監視の成功は、数が多いので出さない
  else if (failure || path !== '/api/health') log.info('request_completed', fields);
}

async function run(route: AnyRoute, exchange: Exchange, options: ServeOptions): Promise<Response> {
  const { c, base } = exchange;
  assertOrigin(c, options);
  const cookies = createHostCookies(c);
  options.authenticator.startRequest?.({ context: base, cookies });
  const ctx = await authorize(route, cookies, base, options);
  if (route.access !== 'public') exchange.log = ctx.log;
  const input = await readInput(route, c, options);
  const result = await route.handler(ctx, input);
  assertAudited(route, base.request);
  if (route.response === null) return c.body(null, 204);
  // 違反は server の誤りなので、そのまま投げて 500 にする
  const output = await route.response.parseAsync(result);
  return c.json(output as object, route.status === 204 ? 200 : route.status);
}

function errorResponse(exchange: Exchange, error: unknown): Response {
  const { c, base } = exchange;
  const appError = toAppError(error);
  finish(exchange, appError.status, { error, code: appError.code });
  const fields = appError instanceof InvalidInputError ? { fields: appError.fields } : {};
  if (appError.retryAfterSeconds !== undefined) {
    c.header('Retry-After', String(appError.retryAfterSeconds));
  }
  if (appError instanceof BodyTimeoutError) c.header('Connection', 'close');
  const body = { code: appError.code, requestId: base.request.id, ...fields };
  return c.json({ error: body }, appError.status);
}

/** 同じ位置では、固定の文字列が :name より先になる並び順の key */
const priority = ({ path }: AnyRoute) =>
  path
    .split('/')
    .map((segment) => (segment.startsWith(':') ? '1' : `0${segment}`))
    .join('/');

export function serveRoutes(app: Hono, options: ServeOptions): void {
  const { routes } = options;
  const registered = new Set<string>();
  // Hono は登録順に照合するので、定義の順に関係なく固定の path が先に当たるようにする
  const ordered = routes.toSorted((a, b) => (priority(a) < priority(b) ? -1 : 1));
  for (const route of ordered) {
    const name = `${route.method.toUpperCase()} ${route.path}`;
    if (!isDefinedRoute(route)) throw new Error(`defineRoute で定義していない route です: ${name}`);
    const key = name.replace(/:[^/]+/g, ':');
    if (registered.has(key)) throw new Error(`同じ method と path の route があります: ${name}`);
    registered.add(key);

    app.on(route.method.toUpperCase(), route.path, async (c) => {
      const exchange = startExchange(c, route.path, createContext(options, c));
      try {
        const response = await run(route, exchange, options);
        finish(exchange, response.status);
        return response;
      } catch (error) {
        return errorResponse(exchange, error);
      }
    });
  }

  app.all('/api/*', (c) => {
    const exchange = startExchange(c, '/api/*', createContext(options, c));
    try {
      assertOrigin(c, options);
    } catch (error) {
      return errorResponse(exchange, error);
    }
    return errorResponse(exchange, new AppError('not_found'));
  });
  // route の外(middleware)の error も、内容を出さずに同じ形にする
  app.onError((error, c) =>
    errorResponse(startExchange(c, '(route の外)', createContext(options)), error),
  );
}
