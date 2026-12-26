/**
 * 表示してよい形にする。drizzle と PostgreSQL の error の message には SQL や値が入りうるので、
 * code と、制約などの名前だけを出す
 */
export function describeOpsError(error: unknown): string {
  let current: unknown = error;
  while (current instanceof Error) {
    const { code, constraint, table } = current as Error & Record<string, unknown>;
    if (typeof code === 'string') {
      return Object.entries({ code, table, constraint })
        .filter(([, value]) => typeof value === 'string')
        .map(([name, value]) => `${name}=${String(value)}`)
        .join(' ');
    }
    if (current.cause === undefined) {
      return current.name === 'Error' ? current.message : current.name;
    }
    current = current.cause;
  }
  return '原因の分からない error';
}
