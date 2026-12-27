import { randomUUID } from 'node:crypto';
import { users } from '../../../src/platform/auth/schema.ts';
import { storageJobs } from '../../../src/platform/storage/index.ts';
import { cancelUpload, startUpload } from '../../../src/platform/storage/service.ts';
import { withUser } from '../../../src/platform/tenant/index.ts';
import { defineJobIsolationCases } from '../../support/job-isolation.ts';

const [purge] = storageJobs;

export default defineJobIsolationCases({
  // 掃除の対象になる、取り消した送信を作る
  setup: async (ctx) => {
    const loginId = `u-${randomUUID()}`;
    const [user] = await ctx.db
      .insert(users)
      .values({ loginId, displayName: `name ${loginId}`, email: `${loginId}@test.example` })
      .returning({ id: users.id });
    if (!user) throw new Error('ユーザーを作れません');
    const owner = withUser(ctx, { id: user.id, permissions: ctx.user.permissions });
    const fileName = `file-${randomUUID()}.txt`;
    const { fileId } = await startUpload(owner, { purpose: 'bbs', fileName, size: 5 });
    await cancelUpload(owner, fileId);
    return { fileId, fileName };
  },
  cases: [{ handler: purge, data: () => ({}) }],
});
