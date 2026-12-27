// 期限切れの session と回数の行の、定期の掃除
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authControlJobs } from '../../src/platform/auth/index.ts';
import { runControlJob } from '../../src/platform/jobs/run.ts';
import { createPublicContext } from '../../src/platform/tenant/index.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { testContext } from '../support/context.ts';
import { createTestEvents, createTestMailer } from '../support/jobs.ts';

let cluster: TestCluster;
let tenants: TestTenant[];

beforeAll(async () => {
  const created = await createTestTenants(2, { control: authControlJobs });
  cluster = created;
  tenants = created.tenants;
});

afterAll(() => cluster.close());

const database = () => cluster.ops(cluster.env.names.controlDatabase);
const now = new Date('2030-01-10T00:00:00Z');

async function run() {
  const ctx = Object.freeze({
    ...createPublicContext({ now, log: testContext().log }),
    control: cluster.control,
  });
  const [handler] = authControlJobs;
  await runControlJob(
    handler,
    ctx,
    {},
    {
      mailer: createTestMailer().mailer,
      events: createTestEvents().events,
      signal: new AbortController().signal,
    },
  );
}

async function addSessions(tenant: TestTenant, label: string, expiresAt: string, count: number) {
  await (
    await database()
  ).query(
    `INSERT INTO public.sessions
       (token_hash, tenant_id, user_id, session_stamp, last_seen_at, expires_at)
     SELECT sha256(convert_to($1::text || $2::text || n::text, 'UTF8')), $2::uuid,
       gen_random_uuid(), gen_random_uuid(), $3::timestamptz, $3::timestamptz
     FROM generate_series(1, $4::int) AS n`,
    [label, tenant.id, expiresAt, count],
  );
}

async function addThrottle(label: string, windowStartedAt: string, blockedUntil: string | null) {
  await (
    await database()
  ).query(
    `INSERT INTO public.auth_throttles (key_hash, attempt_count, window_started_at, blocked_until)
     VALUES (sha256(convert_to($1, 'UTF8')), 1, $2, $3)`,
    [label, windowStartedAt, blockedUntil],
  );
}

describe('auth.cleanup', () => {
  it('migrate の後に、定期実行が登録されている', async () => {
    const { rows } = await (
      await database()
    ).query('SELECT name, cron FROM pgboss.schedule ORDER BY name');
    expect(rows).toEqual([{ name: 'auth.cleanup', cron: '*/10 * * * *' }]);
  });

  it('期限切れの行だけを、1 batch を超える件数でも 1 回で消す', async () => {
    const [a, b] = tenants as [TestTenant, TestTenant];
    await addSessions(a, 'expired', '2030-01-09T00:00:00Z', 2500);
    await addSessions(b, 'expired', '2030-01-10T00:00:00Z', 1);
    await addSessions(a, 'valid', '2030-01-11T00:00:00Z', 1);
    await addSessions(b, 'valid', '2030-01-11T00:00:00Z', 2);
    await addThrottle('stale', '2030-01-08T00:00:00Z', null);
    await addThrottle('unblocked', '2030-01-08T00:00:00Z', '2030-01-09T00:00:00Z');
    await addThrottle('blocked', '2030-01-08T00:00:00Z', '2030-01-11T00:00:00Z');
    await addThrottle('recent', '2030-01-09T12:00:00Z', null);

    await run();

    const control = await database();
    const sessions = await control.query(
      `SELECT tenant_id, count(*)::int AS count, min(expires_at) > $1 AS valid
       FROM public.sessions GROUP BY tenant_id ORDER BY count`,
      [now],
    );
    expect(sessions.rows).toEqual([
      { tenant_id: a.id, count: 1, valid: true },
      { tenant_id: b.id, count: 2, valid: true },
    ]);
    const throttles = await control.query<{ label: string }>(
      `SELECT label FROM unnest(ARRAY['stale', 'unblocked', 'blocked', 'recent']) AS label
       JOIN public.auth_throttles ON key_hash = sha256(convert_to(label, 'UTF8'))
       ORDER BY label`,
    );
    expect(throttles.rows.map((row) => row.label)).toEqual(['blocked', 'recent']);
  });
});
