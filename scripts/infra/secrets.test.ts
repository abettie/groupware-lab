import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const infra = new URL('../../infra/', import.meta.url);
const allFiles = readdirSync(infra, { recursive: true, encoding: 'utf8' }).filter(
  (path) => !path.includes('.terraform/'),
);
const tfFiles = allFiles.filter((path) => path.endsWith('.tf'));
// JSON の書き方は下の検査をすり抜けるので、使わない
const jsonFiles = (paths: string[]) => paths.filter((path) => path.endsWith('.tf.json'));

// 秘密の値が state に入る書き方
const forbidden: [string, RegExp][] = [
  ['random_password', /random_password/],
  ['tls_private_key', /tls_private_key/],
  ['secret_string', /secret_string/],
  ['secret_binary', /secret_binary/],
  ['SecureString', /SecureString/],
  ['password の指定', /(^|[{,\s])(master_)?password\s*=/m],
  ['secret の値の読み取り', /data\s+"aws_secretsmanager_secret_version"/],
  ['secret の版の一覧', /aws_secretsmanager_secret_versions/],
  ['secret の生成', /aws_secretsmanager_random_password/],
  ['access key', /aws_iam_access_key/],
  ['DKIM の秘密鍵', /domain_signing_private_key/],
];

// 環境の印のほかの parameter の読み取りは、値が state に残る
const marker = /^data "aws_ssm_parameter" "environment" \{\n {2}name = "\/gwlab\/environment"\n/gm;

function secretProblems(tf: string): string[] {
  const problems = forbidden.filter(([, pattern]) => pattern.test(tf)).map(([name]) => name);
  if (/data\s+"aws_ssm_parameter/.test(tf.replace(marker, ''))) {
    problems.push('SSM parameter の読み取り');
  }
  return problems;
}

describe('terraform の state に秘密の値を入れない', () => {
  it.each(tfFiles)('%s', (path) => {
    expect(secretProblems(readFileSync(new URL(path, infra), 'utf8'))).toEqual([]);
  });

  it('すべての directory を調べている', () => {
    for (const dir of ['envs/prod/', 'bootstrap/prod/', 'modules/database/']) {
      expect(tfFiles.some((path) => path.startsWith(dir))).toBe(true);
    }
  });

  it('.tf.json を使わない', () => {
    expect(jsonFiles(allFiles)).toEqual([]);
    expect(jsonFiles(['envs/prod/extra.tf.json'])).toHaveLength(1);
  });

  it.each([
    'resource "random_password" "db" {}',
    'resource "tls_private_key" "key" {}',
    '  secret_string = var.value',
    '  secret_binary = var.value',
    '  type = "SecureString"',
    '  password = var.password',
    'master_password   = "x"',
    'data "aws_secretsmanager_secret_version" "db" {}',
    'data "aws_ssm_parameter" "key" {\n  name = "/groupware-lab/ops/db-password"\n}',
    'data "aws_ssm_parameter" "environment" {\n  name = "/groupware-lab/app/x"\n}',
    'data "aws_ssm_parameters_by_path" "all" {}',
    'login = { password = "x" }',
    'login = {name="a",master_password="x"}',
    'resource "aws_iam_access_key" "app" {}',
    'data "aws_secretsmanager_random_password" "db" {}',
    'data "aws_secretsmanager_secret_versions" "db" {}',
    '  domain_signing_private_key = var.key',
  ])('%s を見つける', (tf) => {
    expect(secretProblems(tf)).not.toEqual([]);
  });

  it('環境の印の読み取りと、RDS が作る password は許す', () => {
    const tf =
      'data "aws_ssm_parameter" "environment" {\n  name = "/gwlab/environment"\n}\nmanage_master_user_password = true\n';
    expect(secretProblems(tf)).toEqual([]);
  });
});
