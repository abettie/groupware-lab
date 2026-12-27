// 共通 DB の監査ログの一覧
import { randomUUID } from 'node:crypto';
import type { SystemAuditListOutput } from '@groupware-lab/contract/system-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authControlJobs } from '../../src/platform/auth/index.ts';
import { createAuthFixture, fakeHasher, type AuthFixture } from '../support/auth.ts';
import { createTestCluster, type TestCluster } from '../support/cluster.ts';
import { errorCode } from '../support/password.ts';
import { controlRows, createViaApi, systemActor, tenantInput } from '../support/tenants.ts';

let cluster: TestCluster;
let fixture: AuthFixture;
let actor: Awaited<ReturnType<typeof systemActor>>;
const { hasher } = fakeHasher();

beforeAll(async () => {
  cluster = await createTestCluster({ control: authControlJobs });
  fixture = createAuthFixture(cluster, { hasher });
  actor = await systemActor(cluster, fixture, hasher);
});

afterAll(() => cluster.close());

const get = (query = '') =>
  fixture.send('GET', `/api/system/audit-logs${query}`, { cookie: actor.cookie });

async function page(query = ''): Promise<SystemAuditListOutput> {
  const response = await get(query);
  expect(response.status).toBe(200);
  return (await response.json()) as SystemAuditListOutput;
}

const insert = (occurredAt: string, count: number) =>
  controlRows(
    cluster,
    `INSERT INTO control_audit_logs (occurred_at, actor_type, action, request_id)
     SELECT $1, 'ops', 'ops.migrated', gen_random_uuid() FROM generate_series(1, $2::int)`,
    [occurredAt, count],
  );

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

describe('GET /api/system/audit-logs', () => {
  it('操作した人と対象の表示名を返す', async () => {
    const input = tenantInput();
    const tenant = await createViaApi(fixture, actor.cookie, input);
    await controlRows(
      cluster,
      `INSERT INTO control_audit_logs
         (occurred_at, actor_type, action, target_type, target_id, detail, request_id)
       VALUES ($1, 'ops', 'system_admin.created', 'system_admin', $2, $3, gen_random_uuid()),
         ($1, 'ops', 'ops.jobs_redriven', 'tenant', NULL, '{"count":0}', gen_random_uuid())`,
      ['2027-01-01T00:00:00.000Z', actor.id, { loginId: actor.loginId, email: 'a@test.example' }],
    );

    const { items } = await page('?limit=100');

    const find = (action: string) => items.find((item) => item.action === action);
    expect(find('tenant.created')).toEqual({
      id: expect.any(String) as string,
      occurredAt: fixture.clock.now.toISOString(),
      actorType: 'system_admin',
      actorLoginId: actor.loginId,
      action: 'tenant.created',
      targetType: 'tenant',
      targetId: tenant.id,
      targetLabel: input.code,
      detail: { code: input.code, name: input.name },
      ipAddress: expect.stringMatching(/^10\./) as string,
    });
    expect(find('system_admin.created')).toMatchObject({
      actorType: 'ops',
      actorLoginId: null,
      targetLabel: actor.loginId,
      ipAddress: null,
    });
    expect(find('ops.jobs_redriven')).toMatchObject({
      targetType: 'tenant',
      targetId: null,
      targetLabel: null,
      detail: { count: 0 },
    });
  });

  it('変更の前後と配列を持つ detail も返す', async () => {
    const detail = { roles: { before: [], after: ['a'] }, ids: [randomUUID()], name: null };
    await controlRows(
      cluster,
      `INSERT INTO control_audit_logs (occurred_at, actor_type, action, detail, request_id)
       VALUES ('2028-01-01T00:00:00Z', 'ops', 'sample.changed', $1, gen_random_uuid())`,
      [detail],
    );

    expect((await page('?limit=1')).items[0]?.detail).toEqual(detail);
  });

  it('新しい順に、同じ時刻の行も重複と欠けなく続きを返す', async () => {
    await insert('2026-05-01T00:00:00.000Z', 7);
    await insert('2026-05-01T00:00:00.001Z', 3);
    const all = await controlRows<{ id: string }>(
      cluster,
      'SELECT id FROM control_audit_logs ORDER BY occurred_at DESC, id DESC',
    );

    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const next: SystemAuditListOutput = await page(
        `?limit=3${cursor === null ? '' : `&cursor=${cursor}`}`,
      );
      ids.push(...next.items.map((item) => item.id));
      cursor = next.nextCursor;
    } while (cursor !== null);

    expect(ids).toEqual(all.map((row) => row.id));
  });

  it('limit は既定が 50、最大が 100', async () => {
    await insert('2026-04-01T00:00:00.000Z', 101);

    expect((await page()).items).toHaveLength(50);
    expect((await page('?limit=100')).items).toHaveLength(100);
    for (const limit of ['0', '101', '1.5', 'a', '', '1&limit=2']) {
      expect((await get(`?limit=${limit}`)).status).toBe(400);
    }
  });

  const position = { occurredAt: '2026-05-01T00:00:00.000Z', id: randomUUID() };
  it.each([
    ['空', ''],
    ['JSON でない', 'abc'],
    ['base64url でない文字', 'a+b/'],
    ['項目が足りない', encode({ id: position.id })],
    ['余分な項目', encode({ ...position, limit: 1 })],
    ['ID でない', encode({ ...position, id: "' OR true --" })],
    ['日時でない', encode({ ...position, occurredAt: 'now' })],
    ['DB にない年', encode({ ...position, occurredAt: '0000-01-01T00:00:00.000Z' })],
    ['長すぎる', 'a'.repeat(501)],
  ])('改変した cursor は 400: %s', async (_, cursor) => {
    const response = await get(`?cursor=${encodeURIComponent(cursor)}`);

    expect([response.status, await errorCode(response)]).toEqual([400, 'invalid_request']);
  });

  it('ログインしていなければ 401', async () => {
    expect((await fixture.send('GET', '/api/system/audit-logs')).status).toBe(401);
  });
});
