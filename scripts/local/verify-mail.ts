import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { Check } from './check.ts';
import { endpointOf, type SlotConfig } from './config.ts';
import type { Context } from './context.ts';
import { awsEnv } from './env.ts';
import { mustCapture } from './run.ts';
import { fetchSentMails } from './ses-messages.ts';
import { terraformOutputs } from './terraform.ts';

export async function verifyMail(context: Context, config: SlotConfig, check: Check) {
  const endpoint = endpointOf(config);
  await check('platform/mail で送ったメールの日本語の件名と本文が一致する', async () => {
    const to = 'verify@example.com';
    const marker = randomUUID();
    const { mail_sender_address: from } = await terraformOutputs(context, config);
    await mustCapture(
      process.execPath,
      [
        join(context.paths.root, 'scripts/local/verify-mail-send.ts'),
        from,
        to,
        marker,
        `http://127.0.0.1:${String(config.webPort)}`,
      ],
      { env: awsEnv(process.env, context.paths.home, endpoint), timeoutMs: 60_000 },
    );
    const received = (await fetchSentMails(endpoint)).find((message) =>
      message.Body.text_part?.includes(marker),
    );
    return (
      received?.Source === from &&
      received.Destination.ToAddresses?.join() === to &&
      received.Subject === '【確認】メールの送信' &&
      received.Body.text_part === `これは確認用のメールです。\n${marker}\n`
    );
  });
}
