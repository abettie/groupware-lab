import { randomUUID } from 'node:crypto';
import { storageRoutes } from '../../src/platform/storage/index.ts';
import { createPartUrls, startUpload } from '../../src/platform/storage/service.ts';
import { defineIsolationCases } from '../support/isolation.ts';
import { testObjectStore } from '../support/object-store.ts';

const [partUrls, complete, cancel] = storageRoutes;

export default defineIsolationCases({
  // 開始の API は機能が持つので、service を直接呼ぶ
  setup: async (ctx) => {
    const fileName = `file-${randomUUID()}.txt`;
    const { fileId } = await startUpload(ctx, { purpose: 'bbs', fileName, size: 5 });
    // 完了の case のために、part を送っておく
    const { parts } = await createPartUrls(ctx, fileId, [1]);
    for (const { url } of parts) testObjectStore.put(url);
    return { fileId, fileName };
  },
  cases: [
    {
      route: partUrls,
      request: (d) => ({ params: { fileId: d.fileId }, json: { partNumbers: [1] } }),
    },
    { route: complete, request: (d) => ({ params: { fileId: d.fileId } }) },
    { route: cancel, request: (d) => ({ params: { fileId: d.fileId } }) },
  ],
});
