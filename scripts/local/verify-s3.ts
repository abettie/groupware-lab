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
// infra/modules/permissions の policy の確認
const FILES_PREFIX = 'tenants/gwlab-verify';
const API_ROLE = 'gwlab-verify-api';
const CONDITIONAL_ROLE = 'gwlab-verify-conditional';
const WORKER_ROLE = 'gwlab-verify-worker';
const ATTACHED = [
  [API_ROLE, 'api'],
  [WORKER_ROLE, 'worker'],
] as const;

const policyArn = (name: string) => `arn:aws:iam::${ACCOUNT_ID}:policy/gwlab-${name}`;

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

async function removeObjects(aws: AwsClient, prefix: string): Promise<void> {
  const list = async (operation: string) => {
    const stdout = await aws.must([
      ...['s3api', operation, '--bucket', BUCKET],
      ...['--prefix', `${prefix}/`, '--output', 'json'],
    ]);
    return (stdout.trim() === '' ? {} : JSON.parse(stdout)) as Record<
      string,
      { Key: string; VersionId?: string; UploadId?: string }[] | undefined
    >;
  };
  const listed = await list('list-object-versions');
  for (const { Key, VersionId = 'null' } of [
    ...(listed['Versions'] ?? []),
    ...(listed['DeleteMarkers'] ?? []),
  ]) {
    await aws.must([
      ...['s3api', 'delete-object', '--bucket', BUCKET],
      ...['--key', Key, '--version-id', VersionId],
    ]);
  }
  const uploads = await list('list-multipart-uploads');
  for (const { Key, UploadId = '' } of uploads['Uploads'] ?? []) {
    await aws.must([
      ...['s3api', 'abort-multipart-upload', '--bucket', BUCKET],
      ...['--key', Key, '--upload-id', UploadId],
    ]);
  }
}

export async function removeFixtures(aws: AwsClient): Promise<void> {
  await removeObjects(aws, PREFIX);
  await removeObjects(aws, FILES_PREFIX);
  // 途中で失敗した場合は存在しないので、結果は見ない
  for (const [role, policy] of [
    [PREFIX_ROLE, 'prefix'],
    [CONDITIONAL_ROLE, 'conditional'],
  ] as const) {
    await aws.try(['iam', 'delete-role-policy', '--role-name', role, '--policy-name', policy]);
  }
  // attach した policy がある role は消せない
  for (const [role, policy] of ATTACHED) {
    await aws.try([
      ...['iam', 'detach-role-policy', '--role-name', role],
      ...['--policy-arn', policyArn(policy)],
    ]);
  }
  for (const role of [NO_POLICY_ROLE, PREFIX_ROLE, API_ROLE, CONDITIONAL_ROLE, WORKER_ROLE]) {
    await aws.try(['iam', 'delete-role', '--role-name', role]);
  }
}

async function attachedRole(aws: AwsClient, role: string, policy: string): Promise<Env> {
  await createRole(aws, role);
  await aws.must([
    ...['iam', 'attach-role-policy', '--role-name', role],
    ...['--policy-arn', policyArn(policy)],
  ]);
  return assumeRole(aws, role);
}

/**
 * gwlab-api から分割送信の許可を除いた role。local ではこの許可に条件がなく、
 * 条件のない書き込みまで許すので、If-None-Match の強制はこの role で確かめる
 */
async function conditionalRole(aws: AwsClient): Promise<Env> {
  const json = async (args: string[]) =>
    JSON.parse(await aws.must([...args, '--output', 'json'])) as unknown;
  const arn = policyArn('api');
  const { Policy } = (await json(['iam', 'get-policy', '--policy-arn', arn])) as {
    Policy: { DefaultVersionId: string };
  };
  const { PolicyVersion } = (await json([
    ...['iam', 'get-policy-version', '--policy-arn', arn],
    ...['--version-id', Policy.DefaultVersionId],
  ])) as { PolicyVersion: { Document: { Version: string; Statement: { Sid: string }[] } } };
  const { Document } = PolicyVersion;
  const Statement = Document.Statement.filter(({ Sid }) => Sid !== 'UploadParts');
  if (Statement.length === Document.Statement.length) throw new Error('UploadParts がありません');
  await createRole(aws, CONDITIONAL_ROLE);
  await aws.must([
    ...['iam', 'put-role-policy', '--role-name', CONDITIONAL_ROLE],
    ...['--policy-name', 'conditional'],
    ...['--policy-document', JSON.stringify({ ...Document, Statement })],
  ]);
  return assumeRole(aws, CONDITIONAL_ROLE);
}

async function verifyFilePolicies(aws: AwsClient, body: string, downloaded: string, check: Check) {
  const object = (operation: string, key: string) => [
    ...['s3api', operation, '--bucket', BUCKET, '--key', key],
  ];
  /** 開始と part を env の権限で行い、完了の引数を返す */
  const upload = async (key: string, env: Env = {}) => {
    const id = await aws.must(
      [...object('create-multipart-upload', key), '--query', 'UploadId', '--output', 'text'],
      env,
    );
    const uploadId = ['--upload-id', id.trim()];
    const etag = await aws.must(
      [
        ...object('upload-part', key),
        ...uploadId,
        ...['--part-number', '1', '--body', body, '--query', 'ETag', '--output', 'text'],
      ],
      env,
    );
    const parts = JSON.stringify({ Parts: [{ PartNumber: 1, ETag: etag.trim() }] });
    return [
      ...object('complete-multipart-upload', key),
      ...uploadId,
      ...['--multipart-upload', parts],
    ];
  };
  const createOnly = ['--if-none-match', '*'];

  await check(
    'api の policy で、分割送信が最後まで成功し、上書きと tenants/ の外は拒否',
    async () => {
      const api = await attachedRole(aws, API_ROLE, 'api');
      const key = `${FILES_PREFIX}/files/api`;
      await aws.must([...(await upload(key, api)), ...createOnly], api);
      const again = await aws.try([...(await upload(key, api)), ...createOnly], api);
      const outside = `${PREFIX}/outside`;
      return (
        again.code !== 0 &&
        again.stderr.includes('PreconditionFailed') &&
        denied(await aws.try(object('create-multipart-upload', outside), api)) &&
        denied(
          await aws.try([...object('put-object', outside), '--body', body, ...createOnly], api),
        )
      );
    },
  );
  await check('api の policy は、If-None-Match のない完了と上書きを拒否する', async () => {
    const conditional = await conditionalRole(aws);
    const key = `${FILES_PREFIX}/files/conditional`;
    const complete = await upload(key);
    if (!denied(await aws.try(complete, conditional))) return false;
    await aws.must([...complete, ...createOnly], conditional);
    return denied(await aws.try([...object('put-object', key), '--body', body], conditional));
  });
  await check('worker の policy は、削除できて読めない', async () => {
    const worker = await attachedRole(aws, WORKER_ROLE, 'worker');
    const key = `${FILES_PREFIX}/files/worker`;
    await aws.must([...object('put-object', key), '--body', body]);
    const read = await aws.try([...object('get-object', key), downloaded], worker);
    await aws.must(object('delete-object', key), worker);
    return denied(read);
  });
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
    await verifyFilePolicies(aws, body, downloaded, check);
  } finally {
    await removeFixtures(aws);
  }
}
