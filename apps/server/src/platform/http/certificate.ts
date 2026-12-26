import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// 鍵を disk に書かないように、鍵も証明書も stdout に出す(-keyout - がないと file に書く)
const ARGS = [
  ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1'],
  ...['-noenc', '-keyout', '-', '-out', '-', '-subj', '/CN=groupware-api', '-days', '3650'],
];

const pemBlock = (text: string, label: string) =>
  new RegExp(`-----BEGIN ${label}-----[^-]+-----END ${label}-----\n`).exec(text)?.[0];

/** ALB との区間の暗号化に使う。ALB は発行元を検証しないので、起動のたびに作る */
export async function createSelfSignedCertificate(): Promise<{ key: string; cert: string }> {
  try {
    const { stdout } = await promisify(execFile)('openssl', ARGS, { timeout: 10_000 });
    const key = pemBlock(stdout, 'PRIVATE KEY');
    const cert = pemBlock(stdout, 'CERTIFICATE');
    if (key !== undefined && cert !== undefined) return { key, cert };
  } catch {
    // 元の error は鍵を含みうるので、渡さない
  }
  throw new Error('自己署名証明書を作れません(openssl を確認してください)');
}
