import { createHash, createHmac } from 'node:crypto';
import { REGION } from './config.ts';

export const sha256 = (data: string) => createHash('sha256').update(data).digest('hex');
const hmac = (key: string | Buffer, data: string) =>
  createHmac('sha256', key).update(data).digest();

export interface Presign {
  method: string;
  service: string;
  host: string;
  path: string;
  payloadHash: string;
  /** 署名に含める追加の query。名前が 'X-' より前に並ぶものだけを渡す */
  params?: Record<string, string>;
}

/** test/test で署名した URL の path と query を作る。verify で Host などを自由に変えるために使う */
export function presignedPath({ params = {}, ...target }: Presign): string {
  const { method, service, host, path, payloadHash } = target;
  const time = new Date().toISOString().replace(/[-:]|\.\d+/g, '');
  const day = time.slice(0, 8);
  const scope = `${day}/${REGION}/${service}/aws4_request`;
  const query = Object.entries({
    ...params,
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `test/${scope}`,
    'X-Amz-Date': time,
    'X-Amz-Expires': '300',
    'X-Amz-SignedHeaders': 'host',
  })
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join('&');
  const request = [method, path, query, `host:${host}`, '', 'host', payloadHash].join('\n');
  const key = [day, REGION, service, 'aws4_request'].reduce<string | Buffer>(hmac, 'AWS4test');
  const signature = hmac(key, ['AWS4-HMAC-SHA256', time, scope, sha256(request)].join('\n'));
  return `${path}?${query}&X-Amz-Signature=${signature.toString('hex')}`;
}
