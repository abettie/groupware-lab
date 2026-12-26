// メールの部品。件名は固定の文字列、本文に入れる値は mailField の部品だけに限る
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { z } from 'zod';

declare const fieldBrand: unique symbol;
declare const templateBrand: unique symbol;
declare const mailBrand: unique symbol;

/** mailField で作った schema だけがこの型になる。出力は本文に入れる文字列 */
export type MailField<Input = unknown> = z.ZodType<string, Input> & {
  readonly [fieldBrand]: true;
};

type MailParams = Readonly<Record<string, MailField>>;

/** render のときに APP_ORIGIN を付ける項目 */
const urlFields = new WeakSet<z.ZodType>();

const field = <I>(schema: z.ZodType<string, I>) => schema as MailField<I>;

// 制御文字、改行、単独の surrogate、表示の向きを変える文字(contract の auditField.name と同じ)
const LINE = /^[^\p{Cc}\p{Cs}\u2028\u2029\u200E\u200F\u202A-\u202E\u2066-\u2069]*$/u;

// origin の後ろに付けても接続先が変わらない path。空白と不可視の文字も入れない
const PATH = /^\/(?!\/)(?!.*\.\.)[^\\\s\p{Cc}\p{Cf}\p{Cs}]*$/u;

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

function formatJst(date: Date): string {
  const jst = new Date(date.getTime() + JST_OFFSET_MS);
  const minute = String(jst.getUTCMinutes()).padStart(2, '0');
  return `${String(jst.getUTCFullYear())}年${String(jst.getUTCMonth() + 1)}月${String(jst.getUTCDate())}日 ${String(jst.getUTCHours())}:${minute}`;
}

export const mailField = {
  /** 画面の path。本文では APP_ORIGIN を付けた URL になる */
  url: () => {
    const schema = z.string().max(2000).regex(PATH);
    urlFields.add(schema);
    return field<string>(schema);
  },
  /** 日本時間の「2026年1月2日 3:04」 */
  dateTime: () => field<Date>(z.date().transform(formatJst)),
  /** 1 行の短い文字 */
  line: (max: number) => field<string>(z.string().min(1).max(max).regex(LINE)),
};

export interface MailTemplate<P extends MailParams = MailParams> {
  readonly [templateBrand]: true;
  readonly subject: string;
  readonly params: P;
  readonly body: (values: Readonly<Record<keyof P, string>>) => string;
}

const templates = new WeakSet();

export function defineMailTemplate<const P extends MailParams>(definition: {
  subject: string;
  params: P;
  body: (values: Readonly<Record<keyof P, string>>) => string;
}): MailTemplate<P> {
  const { subject } = definition;
  if (subject.trim() === '' || subject.length > 100 || !LINE.test(subject)) {
    throw new Error('メールの件名は、改行と制御文字のない 1〜100 文字にしてください');
  }
  const template = Object.freeze({ ...definition }) as MailTemplate<P>;
  templates.add(template);
  return template;
}

/** mail() で作ったものだけがこの型になる */
export interface Mail {
  readonly [mailBrand]: true;
}

interface Content {
  to: string;
  subject: string;
  text: (appOrigin: string) => string;
}

const contents = new WeakMap<Mail, Content>();

// ASCII の 1 つの address だけを通す(改行、カンマ、<> は入らない)
const Address = z.email().max(254);

export function mail<P extends MailParams>(
  template: MailTemplate<P>,
  to: string,
  params: { [K in keyof P]: z.input<P[K]> },
): Mail {
  if (!templates.has(template)) throw new Error('メールの template が正しくありません');
  // 値は個人情報なので、message には項目の名前だけを出す
  if (!Address.safeParse(to).success) throw new Error('メールの宛先が正しくありません');
  const result = z.strictObject(template.params).safeParse(params);
  if (!result.success) {
    const names = result.error.issues.map((issue) => String(issue.path[0] ?? 'params'));
    throw new Error(`メールの項目が正しくありません: ${[...new Set(names)].join(', ')}`);
  }
  const values = result.data as Record<keyof P, string>;
  const message = Object.freeze({}) as Mail;
  contents.set(message, {
    to,
    subject: template.subject,
    text: (appOrigin) =>
      template.body(
        Object.fromEntries(
          Object.entries<string>(values).map(([name, value]) => {
            const schema = template.params[name];
            return [name, schema && urlFields.has(schema) ? `${appOrigin}${value}` : value];
          }),
        ) as Record<keyof P, string>,
      ),
  });
  return message;
}

export function renderMail(message: Mail, appOrigin: string) {
  const content = contents.get(message);
  if (!content) throw new Error('mail() で作ったメールではありません');
  return { to: content.to, subject: content.subject, text: content.text(appOrigin) };
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export function createSesMailer(options: {
  region: string;
  endpoint?: string | undefined;
  from: string;
  appOrigin: string;
}): Mailer {
  const { region, endpoint, from, appOrigin } = options;
  if (!Address.safeParse(from).success) throw new Error('メールの送信元が正しくありません');
  const client = new SESv2Client({
    region,
    ...(endpoint === undefined ? {} : { endpoint }),
    // 再試行は job が行う。SDK の再試行は、同じメールが 2 通届く原因になる
    maxAttempts: 1,
    requestHandler: {
      connectionTimeout: 5_000,
      requestTimeout: 10_000,
      // 指定しないと、超えても警告を出すだけで待ち続ける
      throwOnRequestTimeout: true,
    },
  });
  return {
    async send(message) {
      const { to, subject, text } = renderMail(message, appOrigin);
      const utf8 = (data: string) => ({ Data: data, Charset: 'UTF-8' });
      await client.send(
        new SendEmailCommand({
          FromEmailAddress: from,
          Destination: { ToAddresses: [to] },
          Content: { Simple: { Subject: utf8(subject), Body: { Text: utf8(text) } } },
        }),
      );
    },
  };
}
