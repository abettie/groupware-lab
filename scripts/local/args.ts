/** AWS CLI は長い option の省略形も受け付けるので、前方一致で調べる */
export function rejectedAwsArg(args: string[]): string | undefined {
  return args.find((arg) => {
    const name = arg.split('=', 1)[0] ?? '';
    return (
      name.length > 2 && ['--endpoint-url', '--profile'].some((option) => option.startsWith(name))
    );
  });
}

/** 実行する directory、接続先、state は、この CLI が決める */
const FIXED_OPTIONS = ['-chdir', '-var-file', '-state', '-state-out', '-backup', '-backend-config'];
/** 値を次の引数に書ける option */
const VALUE_OPTIONS = ['-var', '-target', '-replace', '-exclude', '-lock-timeout', '-parallelism'];

const singleDash = (arg: string) => arg.replace(/^--/, '-');

/** 保存した plan は、接続先などを中に持っているので適用しない */
function savedPlan(args: string[]): string | undefined {
  const command = args.findIndex((arg) => !arg.startsWith('-'));
  if (args[command] !== 'apply' && args[command] !== 'destroy') return undefined;
  const rest = args.slice(command + 1);
  return rest.find(
    (arg, index) =>
      !arg.startsWith('-') && !VALUE_OPTIONS.includes(singleDash(rest[index - 1] ?? '')),
  );
}

export function rejectedTerraformArg(args: string[]): string | undefined {
  const fixed = args.find((arg, index) => {
    const option = singleDash(arg);
    if (FIXED_OPTIONS.includes(option.split('=', 1)[0] ?? '')) return true;
    if (option.startsWith('-var=endpoint=')) return true;
    return option === '-var' && (args[index + 1]?.startsWith('endpoint=') ?? false);
  });
  return fixed ?? savedPlan(args);
}

/** terraform が自動で読み、provider の接続先などを上書きできる file */
export function overridesTerraform(name: string): boolean {
  return /^(terraform\.tfvars|.*\.auto\.tfvars|(.*_)?override\.tf)(\.json)?$/.test(name);
}

export function parseExecArgs(args: string[]): { ops: boolean; command: string[] } {
  const ops = args[0] === '--ops';
  const rest = ops ? args.slice(1) : args;
  const command = rest.slice(1);
  if (rest[0] !== '--' || command.length === 0) {
    throw new Error('使い方: npm run local -- exec [--ops] -- <command>');
  }
  return { ops, command };
}

export function parseAppArgs(args: string[]): 'start' | 'verify' {
  if (args.length === 0) return 'start';
  if (args.length === 1 && args[0] === 'verify') return 'verify';
  throw new Error('使い方: npm run local -- app [verify]');
}
