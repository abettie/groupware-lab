import type { Reporter, TestModule } from 'vitest/node';

/** skip と todo が 1 件でもあれば失敗にする。DB のテストが黙って抜けないようにする */
export class NoSkipReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const skipped = modules.flatMap((module) => [...module.children.allTests('skipped')]);
    if (skipped.length === 0) return;
    console.error(`skip か todo のテストがあります: ${String(skipped.length)} 件`);
    process.exitCode = 1;
  }
}
