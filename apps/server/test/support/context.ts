import { systemClock } from '../../src/platform/clock/index.ts';
import { createLogger } from '../../src/platform/log/index.ts';
import { createPublicContext } from '../../src/platform/tenant/index.ts';

/** 何も出さない logger */
export const silentLog = createLogger({ service: 'test', destination: { write: () => undefined } });

/** 認証の前の context */
export const testContext = () => createPublicContext({ now: systemClock(), log: silentLog });

/** 出した行を読める logger */
export function captureLog() {
  const lines: string[] = [];
  const log = createLogger({
    service: 'test',
    destination: { write: (line: string) => void lines.push(line) },
  });
  const entries = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  return { log, lines, entries };
}
