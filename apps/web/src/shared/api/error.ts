import { ErrorOutput, errorMessage } from '@groupware-lab/contract/common/error';
import { notifyUnauthenticated } from './unauthenticated.ts';

export interface ApiErrorInit {
  status: number;
  code: string;
  requestId?: string | null;
  fields?: readonly { path: string; code: string }[];
  retryAfterSeconds?: number | null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly fields: readonly { path: string; code: string }[];
  readonly retryAfterSeconds: number | null;

  constructor({
    status,
    code,
    requestId = null,
    fields = [],
    retryAfterSeconds = null,
  }: ApiErrorInit) {
    super(`API error: ${String(status)} ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.fields = fields;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const gatewayStatuses = [502, 503, 504];

export async function toApiError(res: Response): Promise<ApiError> {
  const header = res.headers.get('Retry-After');
  const retryAfterSeconds = header && /^\d+$/.test(header) ? Number(header) : null;
  // proxy が返す HTML など、JSON でない body もある
  const body: unknown = await res.json().catch(() => null);
  const parsed = ErrorOutput.safeParse(body);

  if (!parsed.success) {
    const code = gatewayStatuses.includes(res.status) ? 'unavailable' : 'internal_error';
    return new ApiError({ status: res.status, code, retryAfterSeconds });
  }
  const { code, requestId, fields } = parsed.data.error;
  // API の失敗はすべてここを通る
  if (res.status === 401 && code === 'unauthenticated') notifyUnauthenticated();
  return new ApiError({
    status: res.status,
    code,
    requestId,
    fields: fields ?? [],
    retryAfterSeconds,
  });
}

export interface ErrorDescription {
  message: string;
  requestId: string | null;
  canRetry: boolean;
}

/** fetch が通信できなかったときの例外 */
export function isNetworkError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name))
  );
}

function waitText(seconds: number): string {
  return seconds < 60 ? `${String(seconds)} 秒` : `${String(Math.ceil(seconds / 60))} 分`;
}

export function describeError(
  error: unknown,
  featureMessages?: Readonly<Record<string, string>>,
): ErrorDescription {
  if (!(error instanceof ApiError)) {
    const message = isNetworkError(error)
      ? '通信できませんでした。接続を確認してください'
      : errorMessage('internal_error');
    return { message, requestId: null, canRetry: true };
  }

  let message = errorMessage(error.code, featureMessages);
  if (error.code === 'rate_limited' && error.retryAfterSeconds !== null) {
    message += `（約 ${waitText(error.retryAfterSeconds)}後）`;
  }
  return {
    message,
    requestId: error.requestId,
    canRetry: error.status >= 500 || error.status === 429,
  };
}
