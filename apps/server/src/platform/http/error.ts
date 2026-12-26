// エラーと、その応答への変換(docs/design/api-conventions.md 4 章)
import type { CommonErrorCode } from '@groupware-lab/contract/common/error';
import type { FieldErrorCode } from '@groupware-lab/contract/common/field-error';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { TenantUnavailableError } from '../tenant/index.ts';

const commonStatuses: Record<CommonErrorCode, ContentfulStatusCode> = {
  invalid_request: 400,
  unauthenticated: 401,
  invalid_credentials: 401,
  forbidden: 403,
  origin_mismatch: 403,
  not_found: 404,
  version_conflict: 409,
  invalid_state: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
  unavailable: 503,
};

function isCommonCode(code: string): code is CommonErrorCode {
  return Object.hasOwn(commonStatuses, code);
}

/** 処理で投げる error。機能ごとの code の status は、指定がなければ 409 */
export class AppError extends Error {
  readonly code: string;
  readonly status: ContentfulStatusCode;

  constructor(code: string, options: { status?: ContentfulStatusCode; cause?: unknown } = {}) {
    super(code, { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = options.status ?? (isCommonCode(code) ? commonStatuses[code] : 409);
  }
}

export interface FieldError {
  readonly path: string;
  readonly code: FieldErrorCode;
}

export class InvalidInputError extends AppError {
  readonly fields: readonly FieldError[];

  constructor(fields: readonly FieldError[]) {
    super('invalid_request');
    this.fields = fields;
  }
}

/** error と、その cause を順に返す */
function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let e = error; e !== undefined && !chain.includes(e);) {
    chain.push(e);
    e = e instanceof Error ? e.cause : undefined;
  }
  return chain;
}

function tenantUnavailable(error: unknown): TenantUnavailableError | undefined {
  return causes(error).find((e) => e instanceof TenantUnavailableError);
}

/** 投げられた値を、応答に出してよい内容に変える */
export function toAppError(error: unknown): AppError {
  const tenant = tenantUnavailable(error);
  if (tenant) {
    // 使えないテナントの session は、ログインしていないのと同じに扱う
    const signedOut = ['suspended', 'provisioning', 'not_found'].includes(tenant.reason);
    return new AppError(signedOut ? 'unauthenticated' : 'unavailable');
  }
  return error instanceof AppError ? error : new AppError('internal_error');
}

/**
 * log に出してよい項目。message には入力の値が入ることがあるため含めない
 * (drizzle の error は parameter を message に入れる)。
 */
export function describeError(error: unknown): { name: string; dbCode?: string; reason?: string } {
  const dbCode = causes(error)
    .map((e) => (typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined))
    .find((code) => typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code));
  const tenant = tenantUnavailable(error);
  return {
    name: error instanceof Error ? error.name : typeof error,
    ...(typeof dbCode === 'string' && { dbCode }),
    ...(tenant && { reason: tenant.reason }),
  };
}
