// エラーと、その応答への変換(docs/design/api-conventions.md 4 章)
import type { CommonErrorCode } from '@groupware-lab/contract/common/error';
import type { FieldErrorCode } from '@groupware-lab/contract/common/field-error';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { DbConnectTimeoutError } from '../db/index.ts';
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

const codePattern = /^[a-z][a-z0-9_]{0,63}$/;

/** 処理で投げる error。機能ごとの code の status は、指定がなければ 409 */
export class AppError extends Error {
  readonly code: string;
  readonly status: ContentfulStatusCode;
  /** Retry-After で返す秒数 */
  readonly retryAfterSeconds: number | undefined;

  constructor(
    code: string,
    options: {
      status?: ContentfulStatusCode;
      cause?: unknown;
      retryAfterSeconds?: number;
    } = {},
  ) {
    // code は応答に出るので、ほかの error の message などを渡せないようにする
    if (!codePattern.test(code)) throw new Error('AppError の code の形式が違います');
    super(code, { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = options.status ?? (isCommonCode(code) ? commonStatuses[code] : 409);
    this.retryAfterSeconds = options.retryAfterSeconds;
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
  try {
    const tenant = tenantUnavailable(error);
    if (tenant) {
      // 使えないテナントの session は、ログインしていないのと同じに扱う
      const signedOut = ['suspended', 'provisioning', 'not_found'].includes(tenant.reason);
      return new AppError(signedOut ? 'unauthenticated' : 'unavailable');
    }
    if (error instanceof AppError) return error;
    // 混雑なので、待てば通る
    if (causes(error).some((e) => e instanceof DbConnectTimeoutError)) {
      return new AppError('unavailable');
    }
  } catch {
    // 調べると throw する値も、内容を出さずに 500 にする
  }
  return new AppError('internal_error');
}

/**
 * DB の制約の違反を、制約名の対応表で機能の code に変える。
 * 対応表にない違反は、そのまま投げて 500 にする
 */
export async function convertViolation<T>(
  codes: Readonly<Record<string, string>>,
  run: () => PromiseLike<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    for (const cause of causes(error)) {
      const { code, constraint } = (cause ?? {}) as { code?: unknown; constraint?: unknown };
      if (
        typeof code === 'string' &&
        code.startsWith('23') &&
        typeof constraint === 'string' &&
        Object.hasOwn(codes, constraint)
      ) {
        throw new AppError(codes[constraint] ?? '', { cause: error });
      }
    }
    throw error;
  }
}
