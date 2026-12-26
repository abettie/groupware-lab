import { request, type OutgoingHttpHeaders } from 'node:http';
import type { AwsClient } from './aws.ts';
import type { Check } from './check.ts';
import type { SlotConfig } from './config.ts';
import { presignedPath, sha256 } from './presign.ts';
import { BUCKET, PREFIX, removeFixtures } from './verify-s3.ts';

interface Sent {
  method: string;
  path: string;
  headers?: OutgoingHttpHeaders;
  body?: string;
}

interface Received {
  status: number;
  body: string;
}

/** fetch は Host を変えられないので、node:http を使う */
function send(port: number, { method, path, headers, body = '' }: Sent): Promise<Received> {
  return new Promise((resolve, reject) => {
    const options = {
      host: '127.0.0.1',
      port,
      method,
      path,
      headers: { 'content-length': Buffer.byteLength(body), ...headers },
      agent: false as const,
      timeout: 30_000,
    };
    const outgoing = request(options, (response) => {
      let text = '';
      response.setEncoding('utf8').on('data', (chunk: string) => (text += chunk));
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, body: text });
      });
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error('timeout')));
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

/** Floci ではなく gateway が断った */
const blocked = (response: Received) =>
  response.status === 403 && response.body.includes('<center>nginx</center>');

const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

async function verifySignedRequests(config: SlotConfig, check: Check): Promise<void> {
  const own = `127.0.0.1:${String(config.apiPort)}`;
  const body = 'Action=GetCallerIdentity&Version=2011-06-15';
  const payloadHash = sha256(body);
  const sts = (extra: OutgoingHttpHeaders, host = own) => {
    const path = presignedPath({ method: 'POST', service: 'sts', host, path: '/', payloadHash });
    const headers = { ...FORM, host, ...extra };
    return send(config.apiPort, { method: 'POST', path, headers, body });
  };

  await check('gateway は署名した request を通す', async () => (await sts({})).status === 200);
  const hostile: [string, OutgoingHttpHeaders, string?][] = [
    ['他のサイトの Origin', { origin: 'http://evil.example' }],
    ['Origin: null', { origin: 'null' }],
    ['Sec-Fetch-Site: cross-site', { 'sec-fetch-site': 'cross-site' }],
    ['他の Host', {}, `evil.example:${String(config.apiPort)}`],
  ];
  for (const [name, headers, host] of hostile) {
    await check(`gateway は署名があっても拒否する: ${name}`, async () =>
      blocked(await sts(headers, host)),
    );
  }
  for (const name of ['Action', '%41ction']) {
    await check(`署名した GET の ${name} は gateway が拒否する`, async () => {
      const signed = presignedPath({
        method: 'GET',
        service: 'sts',
        host: own,
        path: '/',
        payloadHash: sha256(''),
        params: { Action: 'GetCallerIdentity', Version: '2011-06-15' },
      });
      const path = signed.replace('Action=', `${name}=`);
      return blocked(await send(config.apiPort, { method: 'GET', path }));
    });
  }
  await check('署名のない POST は Floci が拒否する', async () => {
    const unsigned = 'Action=ListUsers&Version=2010-05-08';
    const sent = { method: 'POST', path: '/', headers: FORM, body: unsigned };
    const response = await send(config.apiPort, sent);
    return response.status === 403 && !blocked(response);
  });
}

export async function verifyGateway(
  aws: AwsClient,
  config: SlotConfig,
  check: Check,
): Promise<void> {
  await verifySignedRequests(config, check);
  const host = `127.0.0.1:${String(config.apiPort)}`;
  const headers = {
    origin: `http://127.0.0.1:${String(config.webPort)}`,
    'sec-fetch-site': 'same-site',
  };
  const signed = (method: string, body = '') => {
    const path = presignedPath({
      method,
      service: 's3',
      host,
      path: `/${BUCKET}/${PREFIX}/gateway`,
      payloadHash: 'UNSIGNED-PAYLOAD',
    });
    return send(config.apiPort, { method, path, headers, body });
  };
  try {
    await check('画面の Origin から署名つき URL の PUT と GET ができる', async () => {
      const put = await signed('PUT', 'gateway');
      const get = await signed('GET');
      return put.status === 200 && get.status === 200 && get.body === 'gateway';
    });
  } finally {
    await removeFixtures(aws);
  }
}
