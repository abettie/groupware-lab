// アプリケーションログ。1 行の JSON を出す。entry とテストのほかは、ctx.log を使う
import { sensitiveName } from '@groupware-lab/contract/common/sensitive';
import { pino, stdTimeFunctions, type DestinationStream } from 'pino';
import { describeError } from './describe-error.ts';

export type LogFields = Readonly<Record<string, string | number | boolean | null>>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, error: unknown, fields?: LogFields): void;
  /** bindings を、以後のすべての行に付ける。すでに付いている項目は変えられない */
  child(bindings: LogFields): Logger;
}

const eventPattern = /^[a-z][a-z0-9_]*$/;
const maxText = 200;
// これより後ろは出力しないので、置き換えの正規表現にも渡さない
const maxScanned = 2000;

/** 出力の形を決める項目。fields と bindings では上書きできない */
const fixed = new Set(['time', 'level', 'service', 'event', 'error']);
/** bindings だけが付ける項目 */
const bound = new Set(['requestId', 'tenantId']);

function cleanText(text: string): string {
  return (
    text
      .slice(0, maxScanned)
      .replace(/\S+/g, (word) =>
        // 署名付きの URL と、user と password を含む接続先
        /x-amz-|:\/\/\S*@/i.test(word) || (word.includes('?') && word.includes('/'))
          ? '[redacted]'
          : word,
      )
      // JWT
      .replace(/eyJ[\w-]*(?:\.[\w-]*){2,4}/g, '[redacted]')
      .replace(/[^\s@"'<>()=,;:]+@[^\s@"'<>()=,;:]+\.[^\s@"'<>()=,;:]+/g, '[redacted]')
      .slice(0, maxText)
  );
}

function cleanValue(name: string, value: unknown): unknown {
  if (sensitiveName.test(name)) return '[redacted]';
  if (typeof value === 'string') return cleanText(value);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  return '[object]';
}

function clean(fields: LogFields, excluded: (name: string) => boolean) {
  return Object.fromEntries(
    Object.entries(fields)
      .filter(([name]) => !excluded(name))
      .map(([name, value]) => [name, cleanValue(name, value)]),
  );
}

export function createLogger({
  service,
  destination,
}: {
  service: string;
  destination?: DestinationStream;
}): Logger {
  const options = {
    base: null,
    timestamp: stdTimeFunctions.isoTime,
    formatters: { level: (label: string) => ({ level: label }) },
  };
  const output = destination ? pino(options, destination) : pino(options);

  function create(bindings: Record<string, unknown>): Logger {
    const write = (
      level: 'info' | 'warn' | 'error',
      event: string,
      fields: LogFields = {},
      extra: object = {},
    ) => {
      try {
        // 同じ key が 2 回出ないように、pino の child を使わず 1 つの object にまとめる
        output[level]({
          service,
          event: eventPattern.test(event) ? event : 'invalid_event',
          ...clean(fields, (name) => fixed.has(name) || bound.has(name)),
          ...bindings,
          ...extra,
        });
      } catch {
        // log の失敗で、処理を失敗させない
      }
    };
    return {
      info: (event, fields) => {
        write('info', event, fields);
      },
      warn: (event, fields) => {
        write('warn', event, fields);
      },
      error: (event, error, fields) => {
        write('error', event, fields, { error: describeError(error) });
      },
      child: (more) => create({ ...clean(more, (name) => fixed.has(name)), ...bindings }),
    };
  }

  return create({});
}
