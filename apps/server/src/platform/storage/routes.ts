// 分割送信の URL、完了、取り消し。送信の開始と取得の API は、権限を確かめる機能が定義する
import { FileSummary, PartUrlsInput, PartUrlsOutput } from '@groupware-lab/contract/common/file';
import { z } from 'zod';
import { defineRoute } from '../http/index.ts';
import { cancelUpload, completeUpload, createPartUrls } from './service.ts';

const params = z.strictObject({ fileId: z.uuid() });

const partUrlsRoute = defineRoute({
  method: 'post',
  path: '/api/uploads/:fileId/parts',
  access: 'signed_in',
  audit: 'none',
  request: { params, json: PartUrlsInput },
  response: PartUrlsOutput,
  handler: (ctx, { params, json }) => createPartUrls(ctx, params.fileId, json.partNumbers),
});

const completeUploadRoute = defineRoute({
  method: 'post',
  path: '/api/uploads/:fileId/complete',
  access: 'signed_in',
  audit: 'none',
  request: { params },
  response: FileSummary,
  handler: (ctx, { params }) => completeUpload(ctx, params.fileId),
});

const cancelUploadRoute = defineRoute({
  method: 'delete',
  path: '/api/uploads/:fileId',
  access: 'signed_in',
  audit: 'none',
  request: { params },
  response: null,
  handler: async (ctx, { params }) => {
    await cancelUpload(ctx, params.fileId);
    return undefined;
  },
});

export const storageRoutes = [partUrlsRoute, completeUploadRoute, cancelUploadRoute] as const;
