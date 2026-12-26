import { describe, expect, it } from 'vitest';
import {
  parseAppArgs,
  overridesTerraform,
  parseExecArgs,
  rejectedAwsArg,
  rejectedTerraformArg,
} from './args.ts';

describe('aws の引数', () => {
  it.each(['--endpoint-url', '--endpoint-url=http://x', '--endpoint', '--en=x', '--profile=a'])(
    '%s は拒否する',
    (arg) => {
      expect(rejectedAwsArg(['s3', 'ls', arg])).toBe(arg);
    },
  );

  it('--prof も拒否する', () => {
    expect(rejectedAwsArg(['--prof', 'a'])).toBe('--prof');
  });

  it('ほかの引数は通す', () => {
    expect(
      rejectedAwsArg(['rds', '--engine', 'postgres', '--prefix=a', '--', 'x']),
    ).toBeUndefined();
  });
});

describe('terraform の引数', () => {
  it.each([
    ['-chdir=/tmp', 'plan'],
    ['--chdir=/tmp', 'plan'],
    ['plan', '-var-file=a.tfvars'],
    ['plan', '-var=endpoint=http://127.0.0.1:1'],
    ['plan', '-var', 'endpoint=http://127.0.0.1:1'],
    ['plan', '-state=a'],
    ['plan', '--state-out', 'a'],
    ['apply', '-backup=a'],
    ['init', '-backend-config=a'],
    ['apply', 'saved.tfplan'],
    ['apply', '-auto-approve', 'saved'],
    ['apply', '--', 'saved'],
  ])('%s %s は拒否する', (...args) => {
    expect(rejectedTerraformArg(args)).toBeDefined();
  });

  it('ほかの引数は通す', () => {
    expect(rejectedTerraformArg(['plan', '-var', 'name=a'])).toBeUndefined();
    expect(
      rejectedTerraformArg(['apply', '-auto-approve', '-target', 'module.a', '-var', 'b=1']),
    ).toBeUndefined();
    expect(rejectedTerraformArg(['state', 'show', 'a.b'])).toBeUndefined();
  });
});

describe('接続先を上書きできる file', () => {
  it.each([
    'terraform.tfvars',
    'terraform.tfvars.json',
    'a.auto.tfvars',
    'a.auto.tfvars.json',
    'override.tf',
    'override.tf.json',
    'a_override.tf',
    'a_override.tf.json',
  ])('%s', (name) => {
    expect(overridesTerraform(name)).toBe(true);
  });

  it.each(['main.tf', 'providers.tf', 'overrides.tf', '.terraform.lock.hcl'])(
    '%s は通す',
    (name) => {
      expect(overridesTerraform(name)).toBe(false);
    },
  );
});

describe('exec の引数', () => {
  it('-- の後ろを command にする', () => {
    expect(parseExecArgs(['--ops', '--', 'npm', '--x'])).toEqual({
      ops: true,
      command: ['npm', '--x'],
    });
  });

  it.each([[[]], [['npm']], [['--']]])('%j は失敗する', (args) => {
    expect(() => parseExecArgs(args)).toThrow('使い方');
  });
});

describe('parseAppArgs', () => {
  it('引数がなければ起動、verify なら確認', () => {
    expect(parseAppArgs([])).toBe('start');
    expect(parseAppArgs(['verify'])).toBe('verify');
  });

  it.each([[['up']], [['verify', 'x']], [['']]])('%j は拒否する', (args) => {
    expect(() => parseAppArgs(args)).toThrow('使い方');
  });
});
