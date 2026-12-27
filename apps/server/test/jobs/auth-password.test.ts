// 申請から設定まで、本物の worker を通して確かめる
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authTenantJobs } from '../../src/platform/auth/index.ts';
import { addUser, createAuthFixture } from '../support/auth.ts';
import { createTestTenants, type TestCluster, type TestTenant } from '../support/cluster.ts';
import { createTestMailer, jobRows, startTestWorker, waitFor } from '../support/jobs.ts';
import { fastReset, NEW_PASSWORD, setRequest, tokenIn } from '../support/password.ts';
import { systemClock } from '../../src/platform/clock/index.ts';

let cluster: TestCluster;
let a: TestTenant;

beforeAll(async () => {
  const created = await createTestTenants(1, { tenant: authTenantJobs });
  cluster = created;
  [a] = created.tenants as [TestTenant];
});

afterAll(() => cluster.close());

describe('パスワードの再設定', () => {
  it('偽った Host を使わないリンクが届き、設定すると知らせが届く', async () => {
    const fixture = createAuthFixture(cluster, { limits: { passwordReset: fastReset } });
    // worker は本物の時刻で動く
    fixture.clock.now = systemClock();
    const user = await addUser(a);
    const { mailer, sent } = createTestMailer();
    const worker = startTestWorker(cluster, { tenantJobs: authTenantJobs, mailer });
    try {
      const res = await fixture.send('POST', '/api/auth/password/forgot', {
        body: { tenantCode: a.code, loginId: user.loginId },
        headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example' },
      });
      expect(res.status).toBe(202);
      await waitFor('リンクのメール', () => sent.length === 1);
      const text = sent[0]?.text ?? '';
      expect(text).toContain('https://groupware.example.com/password/set#');
      expect(text).not.toContain('evil.example');
      const token = tokenIn(text);

      expect((await setRequest(fixture, a.code, token)).status).toBe(204);
      await waitFor('知らせのメール', () => sent.length === 2);
      expect(sent[1]?.subject).toBe('パスワードが設定されました');

      const jobs = [
        ...(await jobRows(a.ops, 'auth.password_reset')),
        ...(await jobRows(a.ops, 'auth.password_changed')),
      ];
      const written = JSON.stringify(jobs) + worker.lines.join() + fixture.log.lines.join();
      expect(written).not.toContain(token);
      expect(written).not.toContain(NEW_PASSWORD);
      expect(written).not.toContain('/password/set#');
    } finally {
      await worker.stop();
    }
  });
});
