import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import type { Env } from './env.ts';

export interface Result {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface Options {
  env: Env;
  cwd?: string | undefined;
  /** 指定しなければ、終わるまで待つ */
  timeoutMs?: number | undefined;
}

const exitCode = (code: number | null, signal: NodeJS.Signals | null) =>
  code ?? 128 + (signal === null ? 0 : constants.signals[signal]);

function run(command: string, args: string[], options: Options, stdio: 'pipe' | 'inherit') {
  return new Promise<Result>((resolve, reject) => {
    const child = spawn(command, args, { env: options.env, cwd: options.cwd, stdio });
    const result = { stdout: '', stderr: '', timedOut: false };
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => (result.stdout += chunk));
    child.stderr?.setEncoding('utf8').on('data', (chunk: string) => (result.stderr += chunk));
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            result.timedOut = true;
            child.kill('SIGKILL');
          }, options.timeoutMs);
    // Ctrl+C は子にも届くので、親は子の終了を待つ
    const ignore = () => undefined;
    const forward = () => child.kill('SIGTERM');
    if (stdio === 'inherit') process.on('SIGINT', ignore).on('SIGTERM', forward);
    const cleanup = () => {
      clearTimeout(timer);
      process.off('SIGINT', ignore).off('SIGTERM', forward);
    };
    child.on('error', (error) => {
      cleanup();
      reject(error);
    });
    child.on('close', (code, signal) => {
      cleanup();
      resolve({ ...result, code: exitCode(code, signal) });
    });
  });
}

export const capture = (command: string, args: string[], options: Options) =>
  run(command, args, options, 'pipe');

export const inherit = async (command: string, args: string[], options: Options) =>
  (await run(command, args, options, 'inherit')).code;

/** 失敗したら例外にする。stdout は秘密の値を含みうるので、message に入れない */
export async function mustCapture(command: string, args: string[], options: Options) {
  const result = await capture(command, args, options);
  if (result.code !== 0 || result.timedOut) {
    const reason = result.timedOut ? 'timeout' : result.stderr.trim();
    throw new Error(`${command} ${args.slice(0, 4).join(' ')} が失敗しました: ${reason}`);
  }
  return result.stdout;
}
