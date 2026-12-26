export type Check = (name: string, work: () => Promise<boolean>) => Promise<void>;

/** 確認を実行して結果を出力する。exitCode は、1 つでも失敗すれば 1 */
export function createChecker() {
  let failed = 0;
  const check: Check = async (name, work) => {
    let passed = false;
    let reason = '';
    try {
      passed = await work();
    } catch (error) {
      reason = error instanceof Error ? ` (${error.message})` : '';
    }
    if (!passed) failed += 1;
    console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${reason}`);
  };
  return { check, exitCode: () => (failed === 0 ? 0 : 1) };
}
