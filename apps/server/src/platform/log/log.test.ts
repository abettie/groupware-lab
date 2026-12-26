import { describe, expect, it } from 'vitest';
import { describeError } from './describe-error.ts';
import { createLogger, type LogFields } from './index.ts';

function setup() {
  const lines: string[] = [];
  const log = createLogger({
    service: 'test',
    destination: { write: (line: string) => void lines.push(line) },
  });
  const last = () => JSON.parse(lines.at(-1) ?? '') as Record<string, unknown>;
  return { log, lines, last };
}

describe('createLogger', () => {
  it('1 行の JSON で、pid と hostname を出さない', () => {
    const { log, lines, last } = setup();

    log.info('started', { port: 1, ok: true, none: null });

    expect(lines).toHaveLength(1);
    expect(Object.keys(last()).sort()).toEqual(
      ['event', 'level', 'none', 'ok', 'port', 'service', 'time'].sort(),
    );
    expect(last()).toMatchObject({ level: 'info', service: 'test', event: 'started', port: 1 });
    expect(new Date(String(last()['time'])).toISOString()).toBe(last()['time']);
  });

  it('改行を含む値で、行が増えない', () => {
    const { log, lines } = setup();

    log.warn('a', { value: 'x\n{"level":"error"}\r\n' });

    expect(lines).toHaveLength(1);
    expect(lines[0]?.trimEnd()).not.toMatch(/[\n\r]/);
  });

  it('event の形式が違えば invalid_event にする', () => {
    const { log, last } = setup();

    log.info('Bad event\n');

    expect(last()['event']).toBe('invalid_event');
  });

  it('秘密の名前の値、メールアドレス、署名付きの URL を消し、長い値は切る', () => {
    const { log, lines, last } = setup();

    log.info('a', {
      password: 'p4ss',
      sessionId: 1,
      mail: 'from user@example.com to <other@example.co.jp>',
      link: 'see https://s3.example.com/a?X-Amz-Signature=abc and /files/1?key=k',
      amz: 'X-Amz-Credential=abc',
      long: 'a'.repeat(300),
    });

    expect(last()).toMatchObject({
      password: '[redacted]',
      sessionId: '[redacted]',
      mail: 'from [redacted] to <[redacted]>',
      link: 'see [redacted] and [redacted]',
      amz: '[redacted]',
      long: 'a'.repeat(200),
    });
    expect(lines.join()).not.toMatch(/p4ss|example|abc/);
  });

  it('password を含む接続先と、JWT を消す', () => {
    const { log, lines, last } = setup();

    log.info('a', {
      db: 'to postgres://user:p4ss@host:5432/db failed',
      header: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln',
      site: 'https://example.com/path',
    });

    expect(last()).toMatchObject({
      db: 'to [redacted] failed',
      header: 'Bearer [redacted]',
      site: 'https://example.com/path',
    });
    expect(lines.join()).not.toMatch(/p4ss|eyJ/);
  });

  it('object などの値は [object] にする', () => {
    const { log, last } = setup();
    const fields: Record<string, unknown> = { a: { b: 'x' }, c: ['y'], d: () => 'z' };

    log.info('a', fields as LogFields);

    expect(last()).toMatchObject({ a: '[object]', c: '[object]', d: '[object]' });
  });

  it('child でも、付いている項目は変えられない', () => {
    const { log, last } = setup();

    log.child({ tenantId: 'a' }).child({ tenantId: 'b' }).info('x');

    expect(last()).toMatchObject({ tenantId: 'a' });
  });

  it('予約された名前は fields で上書きできず、bindings が勝ち、key は重複しない', () => {
    const { log, lines, last } = setup();
    const child = log.child({ requestId: 'r', level: 'x' }).child({ tenantId: 't', extra: 'b' });

    child.info('a', {
      time: 'x',
      level: 'x',
      service: 'x',
      event: 'x',
      requestId: 'x',
      tenantId: 'x',
      error: 'x',
      extra: 'field',
    });

    expect(last()).toMatchObject({
      level: 'info',
      service: 'test',
      event: 'a',
      requestId: 'r',
      tenantId: 't',
      extra: 'b',
    });
    expect(last()).not.toHaveProperty('error');
    const keys = [...(lines[0] ?? '').matchAll(/"([^"]+)":/g)].map((match) => match[1]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('error は message を出さずに describeError にする', () => {
    const { log, lines, last } = setup();

    log.error('failed', new Error('S3cret'), { command: 'x' });

    expect(last()).toMatchObject({ level: 'error', command: 'x', error: { name: 'Error' } });
    expect(lines.join()).not.toContain('S3cret');
  });

  it('出力に失敗しても throw しない', () => {
    const log = createLogger({
      service: 'test',
      destination: {
        write: () => {
          throw new Error('x');
        },
      },
    });

    expect(() => {
      log.info('a');
      log.error('b', new Error('x'));
    }).not.toThrow();
  });
});

describe('describeError', () => {
  it('cause をたどって code などを返し、形の違う値は出さない', () => {
    const cause = Object.assign(new Error('S3cret'), {
      code: '23505',
      constraint: 'posts_title_uq',
      table: 'posts',
      reason: 'connection_failed',
    });
    const error = Object.assign(new Error('S3cret', { cause }), { code: 'bad code S3cret' });

    expect(describeError(error)).toMatchObject({
      name: 'Error',
      code: '23505',
      constraint: 'posts_title_uq',
      table: 'posts',
      reason: 'connection_failed',
    });
    expect(JSON.stringify(describeError(error))).not.toContain('S3cret');
  });

  it('stack は file と行番号だけで、10 件まで', () => {
    const { stack = [] } = describeError(new Error('S3cret'));

    expect(stack.length).toBeGreaterThan(0);
    expect(stack.length).toBeLessThanOrEqual(10);
    for (const frame of stack) expect(frame).toMatch(/^(file:\/\/|node:|\/)[^ ()]*:\d+:\d+$/);
  });

  it.each([
    'x\n    at S3cret',
    'x\n    at S3cret (file:///S3cret.ts:1:1)',
    'x\n    at /S3cret:1:1',
  ])('message の中の frame に似た行 %j は出さない', (message) => {
    const described = describeError(new Error(message));

    expect(described.stack?.length).toBeGreaterThan(0);
    expect(JSON.stringify(described)).not.toContain('S3cret');
  });

  it('constructor で name を変えた error も stack を出す', () => {
    const error = new Error('S3cret');
    error.name = 'AppError';

    const described = describeError(error);

    expect(described.name).toBe('AppError');
    expect(described.stack?.length).toBeGreaterThan(0);
    expect(JSON.stringify(described)).not.toContain('S3cret');
  });

  it('stack が message で始まらなければ、stack を出さない', () => {
    const error = new Error('x');
    error.stack = 'S3cret\n    at /S3cret:1:1';

    expect(describeError(error)).toEqual({ name: 'Error' });
  });

  it('Error でない値は型の名前だけ', () => {
    expect(describeError('S3cret')).toEqual({ name: 'string' });
    expect(describeError(undefined)).toEqual({ name: 'undefined' });
  });

  it('循環する cause でも終わる', () => {
    const error = new Error('x');
    error.cause = error;

    expect(describeError(error).name).toBe('Error');
  });
});
