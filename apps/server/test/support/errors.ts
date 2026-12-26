import { TenantUnavailableError } from '../../src/platform/tenant/index.ts';

/** drizzle は error を包むので、cause をたどって最初の条件に合うものを返す */
function find<T>(error: unknown, pick: (current: Error) => T | undefined): T | undefined {
  for (let current = error; current instanceof Error; current = current.cause) {
    const found = pick(current);
    if (found !== undefined) return found;
  }
  return undefined;
}

export async function errorOf(work: PromiseLike<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('成功しました。失敗するはずの処理です');
}

/** 失敗した処理の PostgreSQL の error code */
export async function codeOf(work: PromiseLike<unknown>): Promise<string | undefined> {
  return find(await errorOf(work), (current) => {
    const { code } = current as Error & { code?: unknown };
    return typeof code === 'string' ? code : undefined;
  });
}

/** 失敗した処理の、cause を含めた message */
export async function messageOf(work: PromiseLike<unknown>): Promise<string> {
  const messages: string[] = [];
  find(await errorOf(work), (current) => void messages.push(current.message));
  return messages.join(' / ');
}

export async function unavailableReason(work: PromiseLike<unknown>) {
  return find(await errorOf(work), (current) =>
    current instanceof TenantUnavailableError ? current.reason : undefined,
  );
}
