// 共通 DB のメールの job は、送信に失敗したら再試行し、リンクを作り直す
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authControlJobs } from '../../src/platform/auth/index.ts';
import { createSystemAdmin } from '../../src/platform/ops/index.ts';
import { hashSecretToken } from '../../src/platform/auth/secret-token.ts';
import { createTestCluster, type TestCluster } from '../support/cluster.ts';
import {
  createTestMailer,
  jobRows,
  retryImmediately,
  startTestWorker,
  waitFor,
} from '../support/jobs.ts';
import { controlOps, newLoginId, systemTokenIn } from '../support/system-auth.ts';

let cluster: TestCluster;

beforeAll(async () => {
  cluster = await createTestCluster({ control: authControlJobs });
  await retryImmediately(await controlOps(cluster), 'system_auth.password_link');
});

afterAll(() => cluster.close());

describe('handleControlMailJob', () => {
  it('送信に失敗すると再試行し、後のリンクだけが残る', async () => {
    const failed: string[] = [];
    const { mailer, sent } = createTestMailer();
    const worker = startTestWorker(cluster, {
      controlJobs: authControlJobs,
      mailer: {
        async send(message) {
          if (failed.length === 0) {
            const first = createTestMailer();
            await first.mailer.send(message);
            failed.push(first.sent[0]?.text ?? '');
            throw new Error('送れません');
          }
          await mailer.send(message);
        },
      },
    });
    try {
      const loginId = newLoginId();
      const id = await createSystemAdmin(cluster.env, {
        loginId,
        email: `${loginId}@test.example`,
      });
      const client = await controlOps(cluster);
      await waitFor('完了', async () =>
        (await jobRows(client, 'system_auth.password_link')).some(
          (job) => job.state === 'completed',
        ),
      );

      expect(sent).toHaveLength(1);
      const token = systemTokenIn(sent[0]?.text ?? '');
      expect(token).not.toBe(systemTokenIn(failed[0] ?? ''));
      const rows = await client.query(
        'SELECT token_hash FROM system_admin_tokens WHERE system_admin_id = $1',
        [id],
      );
      expect(rows.rows).toEqual([{ token_hash: hashSecretToken(token) }]);
    } finally {
      await worker.stop();
    }
  });
});
