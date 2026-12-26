import { endpointOf } from './config.ts';
import { prepareLocalDir, requireSlot, type Context } from './context.ts';
import { guard } from './guard.ts';
import { fetchSentMails, type SentMail } from './ses-messages.ts';

const DEFAULT_COUNT = 10;
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function parseMailsArgs(args: string[]): number {
  const [value = String(DEFAULT_COUNT), ...rest] = args;
  if (rest.length > 0 || !/^[1-9]\d{0,3}$/.test(value)) {
    throw new Error('使い方: npm run local -- mails [件数(1〜9999)]');
  }
  return Number(value);
}

/** 端末を操作する文字を出さない */
const printable = (text: string) => text.replace(/(?![\n\t])\p{Cc}/gu, '');

function formatTime(timestamp: string): string {
  const time = Date.parse(timestamp);
  if (Number.isNaN(time)) return printable(timestamp);
  return new Date(time + JST_OFFSET_MS).toISOString().slice(0, 19).replace('T', ' ');
}

/** 新しい順に count 件を表示する形にする */
export function formatMails(mails: SentMail[], count: number): string {
  if (mails.length === 0) return 'メールはありません';
  return [...mails]
    .sort((a, b) => Date.parse(b.Timestamp) - Date.parse(a.Timestamp))
    .slice(0, count)
    .map((mail) =>
      [
        `--- ${formatTime(mail.Timestamp)} (日本時間)`,
        `宛先: ${printable((mail.Destination.ToAddresses ?? []).join(', '))}`,
        `件名: ${printable(mail.Subject)}`,
        '',
        printable(mail.Body.text_part ?? ''),
      ].join('\n'),
    )
    .join('\n');
}

export async function mails(context: Context, args: string[]): Promise<number> {
  const count = parseMailsArgs(args);
  const config = requireSlot(context);
  prepareLocalDir(context.paths);
  await guard(context, config);
  console.log(formatMails(await fetchSentMails(endpointOf(config)), count));
  return 0;
}
