// API の定義(docs/design/basic-design.md 9 章、api-conventions.md)
import {
  controlAuditActions,
  tenantAuditActions,
  type AuditActionName,
} from '@groupware-lab/contract/audit';
import { permissions, type Permission } from '@groupware-lab/contract/common/permission';
import type { Hono } from 'hono';
import type { BlankEnv, BlankSchema, Schema } from 'hono/types';
import type { JSONParsed } from 'hono/utils/types';
import type { z } from 'zod';
import type { PublicContext, SystemContext, UserContext } from '../tenant/index.ts';
import { checkResponseSchema, schemaFields } from './schema-fields.ts';

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

export type Access = 'public' | 'signed_in' | 'system_admin' | { readonly permission: Permission };

export type ContextOf<A extends Access> = A extends 'public'
  ? PublicContext
  : A extends 'system_admin'
    ? SystemContext
    : UserContext;

export type RouteContext = PublicContext | UserContext | SystemContext;

type ActionNames = readonly [AuditActionName, ...AuditActionName[]];

/** 成功する処理が記録する監査ログ。配列は必ず 1 つ以上、when は記録しないこともある */
export type RouteAudit =
  'none' | ActionNames | { readonly when: string; readonly actions: ActionNames };

/** 変更する API は、監査ログの宣言を省けない */
type AuditDeclaration<M extends HttpMethod> = M extends 'get'
  ? { readonly audit?: RouteAudit }
  : { readonly audit: RouteAudit };

export interface RequestSchemas {
  readonly params?: z.ZodType;
  readonly query?: z.ZodType;
  readonly json?: z.ZodType;
}

/** handler に渡る、検証済みの値 */
export type ParsedInput<Req extends RequestSchemas> = {
  readonly [K in keyof Req]: Req[K] extends z.ZodType ? z.output<Req[K]> : never;
};

type HandlerResult<Res> = Res extends z.ZodType ? z.input<Res> : undefined;

type SuccessStatus = 200 | 201 | 202;

export interface RouteDefinition<
  M extends HttpMethod,
  P extends `/api/${string}`,
  A extends Access,
  Req extends RequestSchemas,
  Res extends z.ZodType | null,
  S extends SuccessStatus,
> {
  readonly method: M;
  readonly path: P;
  readonly access: A;
  readonly request?: Req;
  /** null は本文なし(204) */
  readonly response: Res;
  readonly status?: S;
  /** body の上限を、公開 API と同じ 16 KiB にする */
  readonly smallBody?: true;
  // method の書き方にすると引数の型の検査が緩くなり、公開 API で UserContext を受け取れる
  readonly handler: (
    ctx: ContextOf<A>,
    input: ParsedInput<Req>,
  ) => HandlerResult<Res> | Promise<HandlerResult<Res>>;
}

export interface Route<
  M extends HttpMethod,
  P extends `/api/${string}`,
  A extends Access,
  Req extends RequestSchemas,
  Res extends z.ZodType | null,
  S extends SuccessStatus,
> {
  readonly method: M;
  readonly path: P;
  readonly access: A;
  readonly request: Req;
  readonly response: Res;
  readonly status: Res extends null ? 204 : S;
  readonly audit: RouteAudit;
  readonly smallBody?: true;
  // こちらは method の書き方にして、どの route も AnyRoute に入るようにする
  handler(ctx: ContextOf<A>, input: ParsedInput<Req>): unknown;
}

export interface AnyRoute {
  readonly method: HttpMethod;
  readonly path: `/api/${string}`;
  readonly access: Access;
  readonly request: RequestSchemas;
  readonly response: z.ZodType | null;
  readonly status: SuccessStatus | 204;
  readonly audit: RouteAudit;
  readonly smallBody?: true;
  handler(ctx: RouteContext, input: unknown): unknown;
}

const definedRoutes = new WeakSet<AnyRoute>();

/** 検査を通った定義かどうか。複製や手書きの object は false */
export function isDefinedRoute(route: AnyRoute): boolean {
  return definedRoutes.has(route);
}

const pathPattern = /^\/api(\/([a-z0-9-]+|:[a-zA-Z][a-zA-Z0-9]*))+$/;
const requestKeys = new Set(['params', 'query', 'json']);

function objectKeys(schema: z.core.$ZodType): string[] | undefined {
  const { def } = (schema as z.core.$ZodTypes)._zod;
  return def.type === 'object' ? Object.keys(def.shape) : undefined;
}

function checkAudit(
  { path, audit }: AnyRoute,
  declared: boolean,
  fail: (reason: string) => never,
): void {
  if (!declared) fail('GET 以外は audit を指定してください');
  if (audit === 'none') return;
  const actions = 'actions' in audit ? audit.actions : audit;
  if ('when' in audit && !audit.when) fail('audit の when に、記録する条件を書いてください');
  if (actions.length === 0) fail('audit の操作がありません。記録しない場合は none にしてください');
  const list = path.startsWith('/api/system/') ? controlAuditActions : tenantAuditActions;
  if (actions.some((action) => !Object.hasOwn(list, action))) {
    fail('audit に指定できるのは、この path の監査ログの一覧にある操作だけです');
  }
}

/** 型を避けて省いた指定や、知らない権限名を見つける */
function isAccess(access: unknown): boolean {
  if (access === 'public' || access === 'signed_in' || access === 'system_admin') return true;
  if (typeof access !== 'object' || access === null) return false;
  if (Object.keys(access).join() !== 'permission') return false;
  return (permissions as unknown[]).includes((access as { permission: unknown }).permission);
}

function check(route: AnyRoute, status: SuccessStatus | undefined, auditDeclared: boolean): void {
  const { method, path, access, request, response } = route;
  const fail = (reason: string): never => {
    throw new Error(`route ${method.toUpperCase()} ${path}: ${reason}`);
  };

  if (!isAccess(access)) {
    fail(
      'access は public、signed_in、system_admin か、定義した権限名の permission にしてください',
    );
  }
  if (!pathPattern.test(path)) fail('path は /api/ で始まる kebab-case と :name で書いてください');
  if (path.startsWith('/api/system/')) {
    if (access !== 'system_admin' && access !== 'public') {
      fail('/api/system/ の下の access は system_admin か public です');
    }
  } else if (access === 'system_admin') {
    fail('system_admin の path は /api/system/ の下に置いてください');
  }
  if (method === 'get' && request.json) fail('GET に json は指定できません');
  if (response === null && status !== undefined) fail('response が null の status は 204 です');
  if (Object.keys(request).some((key) => !requestKeys.has(key))) {
    fail('request に指定できるのは params、query、json だけです');
  }

  const names = [...path.matchAll(/:([^/]+)/g)].map((match) => match[1] ?? '');
  const keys = request.params ? objectKeys(request.params) : [];
  if (
    keys === undefined ||
    new Set(names).size !== names.length ||
    [...names].sort().join() !== [...keys].sort().join()
  ) {
    fail('path の :name と params の項目が一致しません');
  }
  if (request.query && !objectKeys(request.query)) fail('query は z.strictObject にしてください');
  for (const schema of [request.params, request.query, request.json]) {
    if (!schema) continue;
    for (const { path: field, kind, bounded } of schemaFields(schema)) {
      if (kind === 'string' && !bounded) {
        fail(`${field.join('.')} の文字列に長さの上限(.max)がありません`);
      }
    }
  }
  if (response) checkResponseSchema(response);
  checkAudit(route, auditDeclared, fail);
}

function freezeAudit(audit: RouteAudit): RouteAudit {
  if (audit === 'none') return audit;
  const copy = (names: ActionNames): ActionNames => {
    const copied: ActionNames = [...names];
    return Object.freeze(copied);
  };
  if ('actions' in audit) {
    return Object.freeze({ when: audit.when, actions: copy(audit.actions) });
  }
  return copy(audit);
}

export function defineRoute<
  const M extends HttpMethod,
  const P extends `/api/${string}`,
  const A extends Access,
  Res extends z.ZodType | null,
  Req extends RequestSchemas = object,
  const S extends SuccessStatus = 200,
>(
  definition: RouteDefinition<M, P, A, Req, Res, S> & AuditDeclaration<M>,
): Route<M, P, A, Req, Res, S> {
  const { method, path, access, response, status, handler, audit } = definition;
  const route = Object.freeze({
    method,
    path,
    access: typeof access === 'object' ? Object.freeze({ ...access }) : access,
    request: Object.freeze({ ...definition.request }) as Req,
    response,
    status: (response === null ? 204 : (status ?? 200)) as Res extends null ? 204 : S,
    audit: freezeAudit(audit ?? 'none'),
    ...(definition.smallBody && { smallBody: true as const }),
    handler,
  });
  check(route, status, method === 'get' || 'audit' in definition);
  definedRoutes.add(route);
  return route;
}

type ClientInput<Req> = {
  [K in keyof Req as K extends 'params' ? 'param' : K]: Req[K] extends z.ZodType
    ? z.input<Req[K]>
    : never;
};

type Endpoint<R> = R extends AnyRoute
  ? {
      [Path in R['path']]: {
        [Method in `$${R['method']}`]: {
          input: ClientInput<R['request']>;
          output: R['response'] extends z.ZodType ? JSONParsed<z.output<R['response']>> : null;
          outputFormat: R['response'] extends z.ZodType ? 'json' : 'body';
          status: R['status'];
        };
      };
    }
  : never;

type Intersect<U> = (U extends unknown ? (value: U) => void : never) extends (
  value: infer I,
) => void
  ? I
  : never;

/** 画面の hc<ApiOf<typeof routes>> に使う型。型の計算を軽くするため、機能ごとに作る */
export type ApiOf<Routes extends readonly AnyRoute[]> = Hono<
  BlankEnv,
  Intersect<Endpoint<Routes[number]>> extends infer Merged extends Schema ? Merged : BlankSchema
>;
