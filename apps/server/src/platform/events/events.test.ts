import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEventBridgeSender } from './index.ts';

interface Received {
  headers: IncomingHttpHeaders;
  body: unknown;
}

const received: Received[] = [];
let response: object;
let server: Server;
let endpoint: string;

beforeAll(async () => {
  // SDK は環境の認証情報を使う
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'test');
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'test');
  server = createServer((request, reply) => {
    let text = '';
    request.on('data', (chunk: Buffer) => (text += chunk.toString()));
    request.on('end', () => {
      received.push({ headers: request.headers, body: JSON.parse(text) });
      reply.writeHead(200, { 'content-type': 'application/x-amz-json-1.1' });
      reply.end(JSON.stringify(response));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

beforeEach(() => {
  received.length = 0;
  response = { FailedEntryCount: 0, Entries: [{ EventId: 'id' }] };
});

const send = (signal = new AbortController().signal) =>
  createEventBridgeSender({ region: 'ap-northeast-1', endpoint }).requestProvisioning(signal);

describe('createEventBridgeSender', () => {
  it('固定の内容の event を 1 件だけ送る', async () => {
    await send();

    expect(received).toHaveLength(1);
    expect(received[0]?.headers['x-amz-target']).toBe('AWSEvents.PutEvents');
    expect(received[0]?.body).toEqual({
      Entries: [
        { Source: 'groupware-lab', DetailType: 'tenant.provisioning_requested', Detail: '{}' },
      ],
    });
  });

  it('受け付けられなかった event があれば失敗にする', async () => {
    response = { FailedEntryCount: 1, Entries: [{ ErrorCode: 'InternalFailure' }] };

    await expect(send()).rejects.toMatchObject({ code: 'InternalFailure' });
  });

  it('打ち切られた実行は送らない', async () => {
    await expect(send(AbortSignal.abort())).rejects.toThrow();
    expect(received).toHaveLength(0);
  });
});
