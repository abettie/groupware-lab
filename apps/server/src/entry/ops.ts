/** 運用の操作。1 回実行して終わる */
const commands = new Map<string, (args: string[]) => Promise<void>>([]);

const [name = '', ...args] = process.argv.slice(2);
const command = commands.get(name);
if (command === undefined) {
  // 入力した値は、改行などが log に混ざらないように出さない
  const names = [...commands.keys()].join(' | ') || 'まだありません';
  console.error(`使い方: node apps/server/src/entry/ops.ts <command>(command: ${names})`);
  process.exitCode = 1;
} else {
  await command(args);
}
