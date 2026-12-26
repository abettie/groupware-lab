import { readFileSync } from 'node:fs';
import { connect } from 'node:net';
import { connect as connectTls } from 'node:tls';
import type { Check } from './check.ts';
import type { SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { query } from './db.ts';
import { readEnvFile } from './envfile.ts';
import { terraformOutputs } from './terraform.ts';

/** PostgreSQL の SSLRequest(長さ 8、code 80877103) */
const SSL_REQUEST = Buffer.from([0, 0, 0, 8, 4, 210, 22, 47]);

/** アプリと同じ経路で、CA と host 名を検証した TLS を確かめる。認証はしない */
function verifiedTls(port: number, ca: Buffer): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.setTimeout(10_000, () => socket.destroy(new Error('timeout')));
    socket.on('error', reject);
    socket.once('connect', () => socket.write(SSL_REQUEST));
    socket.once('data', (reply) => {
      if (reply.toString() !== 'S') {
        socket.destroy();
        resolve(false);
        return;
      }
      const secure = connectTls({ socket, ca, host: '127.0.0.1' }, () => {
        resolve(secure.authorized);
        secure.destroy();
      });
      secure.on('error', reject);
    });
  });
}

export async function verifyDatabase(
  context: Context,
  config: SlotConfig,
  check: Check,
): Promise<void> {
  const outputs = await terraformOutputs(context, config);
  await check('PostgreSQL の version が terraform の engine_version と一致する', async () => {
    const result = await query(context, config, 'show server_version');
    return result.stdout.trim().split(' ')[0] === outputs.db_engine_version;
  });
  await check('TLS なしの DB 接続は拒否される', async () => {
    const result = await query(context, config, 'select 1', { PGSSLMODE: 'disable' });
    return result.code !== 0 && /no encryption|SSL|TLS/i.test(result.stderr);
  });
  await check('sslmode=verify-full で接続できる', async () => {
    return (await query(context, config, 'select 1')).code === 0;
  });
  await check('host の 127.0.0.1 から、証明書を検証した TLS で接続できる', () => {
    const env = readEnvFile(context.paths.envFile);
    return verifiedTls(Number(env['DB_PORT']), readFileSync(env['DB_CA_FILE'] ?? ''));
  });
}
