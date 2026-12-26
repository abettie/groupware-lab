// log の error の項目に出す内容。message には入力の値や SQL が入りうるので、出さない

export interface ErrorDescription {
  name: string;
  code?: string;
  constraint?: string;
  table?: string;
  reason?: string;
  /** file と行番号だけ */
  stack?: string[];
}

const namePattern = /^[A-Za-z_$][\w$]{0,63}$/;
const codePattern = /^[A-Z0-9_]{1,40}$/;
const identifierPattern = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const reasonPattern = /^[a-z_]{1,40}$/;
const framePattern = /^ {4}at (?:async )?(?:[^()]*\()?((?:file:\/\/|node:|\/)[^()]*:\d+:\d+)\)?$/;
const maxCauses = 10;
const maxFrames = 10;

/** getter や proxy が throw しても、log を出せるようにする */
function read(value: unknown, key: string): unknown {
  try {
    return (value as Record<string, unknown> | null | undefined)?.[key];
  } catch {
    return undefined;
  }
}

function isError(value: unknown): boolean {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

/** error と、その cause */
function causes(error: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let e = error; typeof e === 'object' && e !== null && chain.length < maxCauses;) {
    if (chain.includes(e)) break;
    chain.push(e);
    e = read(e, 'cause');
  }
  return chain;
}

function first(chain: unknown[], key: string, pattern: RegExp): string | undefined {
  return chain
    .map((e) => read(e, key))
    .find((value): value is string => typeof value === 'string' && pattern.test(value));
}

/** stack の先頭の message を除いた残りから、場所だけを取り出す。message を除けなければ出さない */
function frames(error: unknown): string[] | undefined {
  const [stack, name, message] = ['stack', 'name', 'message'].map((key) => read(error, key));
  if (typeof stack !== 'string' || typeof name !== 'string' || typeof message !== 'string') {
    return undefined;
  }
  // constructor で name を変えた error の stack は、元の Error で始まる
  const header = [name, 'Error']
    .map((prefix) => `${message === '' ? prefix : `${prefix}: ${message}`}\n`)
    .find((candidate) => stack.startsWith(candidate));
  if (header === undefined) return undefined;
  return stack
    .slice(header.length)
    .split('\n')
    .flatMap((line) => framePattern.exec(line)?.[1] ?? [])
    .slice(0, maxFrames);
}

export function describeError(error: unknown): ErrorDescription {
  if (!isError(error)) return { name: typeof error };
  const chain = causes(error);
  const name = read(error, 'name');
  const optional = {
    code: first(chain, 'code', codePattern),
    constraint: first(chain, 'constraint', identifierPattern),
    table: first(chain, 'table', identifierPattern),
    reason: first(chain, 'reason', reasonPattern),
    stack: frames(error),
  };
  return {
    name: typeof name === 'string' && namePattern.test(name) ? name : 'Error',
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
  };
}
