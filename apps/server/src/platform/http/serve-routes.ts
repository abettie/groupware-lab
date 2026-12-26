// route を Hono に登録して実行する。/api の route を足してよいのはこの file だけ
import { toFieldErrorCode } from '@groupware-lab/contract/common/field-error';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import type { Clock } from '../clock/index.ts';
import {
  assertContext,
  type PublicContext,
  type SystemContext,
  type UserContext,
} from '../tenant/index.ts';
import { isDefinedRoute, type AnyRoute, type RouteContext } from './define-route.ts';
import { AppError, InvalidInputError, toAppError, type FieldError } from './error.ts';
import { schemaFields } from './schema-fields.ts';

interface Credentials {
  readonly headers: Headers;
  /** この request の context の元。now などは、これを引き継ぐ */
  readonly context: PublicContext;
}

/** 認証できなければ undefined を返す */
export interface Authenticator {
  authenticateUser(credentials: Credentials): Promise<UserContext | undefined>;
  authenticateSystem(credentials: Credentials): Promise<SystemContext | undefined>;
}

export interface ErrorInfo {
  readonly requestId: string;
  readonly method: string;
  /** 定義の path。実際の path は、ID を含むので渡さない */
  readonly path: string;
}

export interface ServeOptions {
  readonly routes: readonly AnyRoute[];
  readonly authenticator: Authenticator;
  readonly clock: Clock;
  readonly onError: (error: unknown, info: ErrorInfo) => void;
}

const maxBodyBytes = 1024 * 1024;
const maxFieldErrors = 100;

async function authorize(
  route: AnyRoute,
  headers: Headers,
  { authenticator, clock }: ServeOptions,
): Promise<RouteContext> {
  const { access } = route;
  const context: PublicContext = Object.freeze({ now: clock() });
  if (access === 'public') return context;
  if (access === 'system_admin') {
    const system = await authenticator.authenticateSystem({ headers, context });
    if (!system) throw new AppError('unauthenticated');
    return system;
  }
  const ctx = await authenticator.authenticateUser({ headers, context });
  if (!ctx) throw new AppError('unauthenticated');
  // 認証の実装が値を差し替えた context は使わない
  assertContext(ctx);
  if (access !== 'signed_in' && !ctx.user.permissions.has(access.permission)) {
    throw new AppError('forbidden');
  }
  return ctx;
}

const invalidBody = () => new InvalidInputError([{ path: '', code: 'invalid' }]);

async function readJson(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json' || !request.body) throw invalidBody();

  // Content-Length は信用できないため、読みながら数える
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    size += read.value.byteLength;
    if (size > maxBodyBytes) {
      await reader.cancel();
      throw new AppError('payload_too_large');
    }
    chunks.push(read.value);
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
  const params = new URL(url).searchParams;
  // fromEntries は、__proto__ などの名前も自分の項目にする
  return Object.fromEntries(
    [...new Set(params.keys())].map((key) => {
      const values = params.getAll(key);
      return [key, values.length > 1 || arrays.has(key) ? values : values[0]];
    }),
  );
}

async function readInput(route: AnyRoute, c: Context): Promise<Record<string, unknown>> {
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
  if (json) await parse('json', json, await readJson(c.req.raw));
  if (fields.length > 0) throw new InvalidInputError(fields.slice(0, maxFieldErrors));
  return input;
}

async function run(route: AnyRoute, c: Context, options: ServeOptions): Promise<Response> {
  const ctx = await authorize(route, c.req.raw.headers, options);
  const input = await readInput(route, c);
  const result = await route.handler(ctx, input);
  if (route.response === null) return c.body(null, 204);
  // 違反は server の誤りなので、そのまま投げて 500 にする
  const output = await route.response.parseAsync(result);
  return c.json(output as object, route.status === 204 ? 200 : route.status);
}

function errorResponse(
  c: Context,
  error: unknown,
  path: string,
  onError: ServeOptions['onError'],
): Response {
  const requestId = crypto.randomUUID();
  const appError = toAppError(error);
  if (appError.status >= 500) onError(error, { requestId, method: c.req.method, path });
  const fields = appError instanceof InvalidInputError ? { fields: appError.fields } : {};
  return c.json({ error: { code: appError.code, requestId, ...fields } }, appError.status);
}

/** 同じ位置では、固定の文字列が :name より先になる並び順の key */
const priority = ({ path }: AnyRoute) =>
  path
    .split('/')
    .map((segment) => (segment.startsWith(':') ? '1' : `0${segment}`))
    .join('/');

export function serveRoutes(app: Hono, options: ServeOptions): void {
  const { routes, onError } = options;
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
      try {
        return await run(route, c, options);
      } catch (error) {
        return errorResponse(c, error, route.path, onError);
      }
    });
  }

  app.all('/api/*', (c) => errorResponse(c, new AppError('not_found'), '/api/*', onError));
  // route の外(middleware)の error も、内容を出さずに同じ形にする
  app.onError((error, c) => errorResponse(c, error, '(route の外)', onError));
}
