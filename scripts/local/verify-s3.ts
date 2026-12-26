import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AwsClient } from './aws.ts';
import { ACCOUNT_ID, endpointOf, type SlotConfig } from './config.ts';
import type { Env } from './env.ts';
import type { Result } from './run.ts';
import { secretStrings } from './secret.ts';
import type { Check } from './check.ts';

export const BUCKET = 'gwlab-files';
export const PREFIX = 'verify';
const OWN_KEY = `${PREFIX}/a/object`;
const OTHER_KEY = `${PREFIX}/b/object`;
const NO_POLICY_ROLE = 'gwlab-verify-nopolicy';
const PREFIX_ROLE = 'gwlab-verify-prefix';

const denied = (result: Result) =>
  result.code !== 0 && /AccessDenied|Forbidden|403/.test(result.stderr);

async function createRole(aws: AwsClient, name: string): Promise<void> {
  const trust = {
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Principal: { AWS: `arn:aws:iam::${ACCOUNT_ID}:root` },
        Action: 'sts:AssumeRole',
      },
    ],
  };
  const document = JSON.stringify(trust);
  await aws.must([
    ...['iam', 'create-role', '--role-name', name],
    ...['--assume-role-policy-document', document],
  ]);
}

async function assumeRole(aws: AwsClient, name: string): Promise<Env> {
  const stdout = await aws.must([
    ...['sts', 'assume-role', '--role-session-name', 'verify', '--output', 'json'],
    ...['--role-arn', `arn:aws:iam::${ACCOUNT_ID}:role/${name}`],
  ]);
  const Credentials = secretStrings(
    stdout,
    ['AccessKeyId', 'SecretAccessKey', 'SessionToken'],
    'Credentials',
  );
  return {
    AWS_ACCESS_KEY_ID: Credentials.AccessKeyId,
    AWS_SECRET_ACCESS_KEY: Credentials.SecretAccessKey,
    AWS_SESSION_TOKEN: Credentials.SessionToken,
  };
}

export async function removeFixtures(aws: AwsClient): Promise<void> {
  const stdout = await aws.must([
    ...['s3api', 'list-object-versions', '--bucket', BUCKET],
    ...['--prefix', `${PREFIX}/`, '--output', 'json'],
  ]);
  const listed = (stdout.trim() === '' ? {} : JSON.parse(stdout)) as Record<
    string,
    { Key: string; VersionId: string }[] | undefined
  >;
  for (const { Key, VersionId } of [
    ...(listed['Versions'] ?? []),
    ...(listed['DeleteMarkers'] ?? []),
  ]) {
    await aws.must([
      ...['s3api', 'delete-object', '--bucket', BUCKET],
      ...['--key', Key, '--version-id', VersionId],
    ]);
  }
  // 途中で失敗した場合は存在しないので、結果は見ない
  await aws.try([
    ...['iam', 'delete-role-policy', '--role-name', PREFIX_ROLE],
    ...['--policy-name', 'prefix'],
  ]);
  for (const role of [NO_POLICY_ROLE, PREFIX_ROLE]) {
    await aws.try(['iam', 'delete-role', '--role-name', role]);
  }
}

export async function verifyS3(
  aws: AwsClient,
  config: SlotConfig,
  temporary: string,
  check: Check,
): Promise<void> {
  const body = join(temporary, 'body');
  const downloaded = join(temporary, 'downloaded');
  writeFileSync(body, 'verify');
  const bucketUrl = `${endpointOf(config)}/${BUCKET}`;
  const put = (key: string) => ['s3api', 'put-object', '--bucket', BUCKET, '--key', key];
  const get = (key: string) => [
    ...['s3api', 'get-object', '--bucket', BUCKET, '--key', key],
    downloaded,
  ];
  const rejected = async (env: Env, code: string) => {
    const result = await aws.try(get(OWN_KEY), env);
    return result.code !== 0 && result.stderr.includes(code);
  };

  await removeFixtures(aws);
  try {
    for (const key of [OWN_KEY, OTHER_KEY]) await aws.must([...put(key), '--body', body]);

    await check('S3 の匿名の GET は拒否される', async () => {
      const response = await fetch(`${bucketUrl}/${OWN_KEY}`, { redirect: 'manual' });
      return response.status === 403;
    });
    await check('誤った secret は拒否される', () =>
      rejected({ AWS_SECRET_ACCESS_KEY: 'wrong' }, 'SignatureDoesNotMatch'),
    );
    await check('存在しない access key は拒否される', () =>
      rejected({ AWS_ACCESS_KEY_ID: 'gwlab-unknown-key' }, 'InvalidAccessKeyId'),
    );
    await check('policy のない role は S3 が拒否される', async () => {
      await createRole(aws, NO_POLICY_ROLE);
      const credentials = await assumeRole(aws, NO_POLICY_ROLE);
      return denied(await aws.try(get(OWN_KEY), credentials));
    });
    await check('prefix を限った role は自分の prefix だけ使える', async () => {
      await createRole(aws, PREFIX_ROLE);
      const policy = {
        Version: '2012-10-17',
        Statement: [
          {
            Effect: 'Allow',
            Action: ['s3:GetObject', 's3:PutObject'],
            Resource: `arn:aws:s3:::${BUCKET}/${PREFIX}/a/*`,
          },
        ],
      };
      await aws.must([
        ...['iam', 'put-role-policy', '--role-name', PREFIX_ROLE, '--policy-name', 'prefix'],
        ...['--policy-document', JSON.stringify(policy)],
      ]);
      const credentials = await assumeRole(aws, PREFIX_ROLE);
      await aws.must(get(OWN_KEY), credentials);
      await aws.must([...put(OWN_KEY), '--body', body], credentials);
      return (
        denied(await aws.try(get(OTHER_KEY), credentials)) &&
        denied(await aws.try([...put(OTHER_KEY), '--body', body], credentials))
      );
    });
  } finally {
    await removeFixtures(aws);
  }
}
