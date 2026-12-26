// verify-mail.ts が子 process で実行する。SDK が利用者の認証情報を読まないように、環境を分ける
import {
  createSesMailer,
  defineMailTemplate,
  mail,
  mailField,
} from '../../apps/server/src/platform/mail/index.ts';
import { REGION } from './config.ts';

const endpoint = process.env['AWS_ENDPOINT_URL'];
if (!endpoint?.startsWith('http://127.0.0.1:')) {
  throw new Error('local の endpoint にだけ実行できます');
}

const [from = '', to = '', marker = '', appOrigin = ''] = process.argv.slice(2);

const template = defineMailTemplate({
  subject: '【確認】メールの送信',
  params: { marker: mailField.line(100) },
  body: ({ marker }) => `これは確認用のメールです。\n${marker}\n`,
});

await createSesMailer({
  region: REGION,
  endpoint,
  from,
  appOrigin,
}).send(mail(template, to, { marker }));
