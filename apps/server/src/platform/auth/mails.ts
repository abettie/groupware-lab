// 氏名、ログイン ID、テナント名は入れない
import { defineMailTemplate, mailField } from '../mail/index.ts';

const linkMail = (subject: string, lead: string) =>
  defineMailTemplate({
    subject,
    params: { url: mailField.url(), expiresAt: mailField.dateTime() },
    body: ({ url, expiresAt }) =>
      `${lead}\n次の URL を開いて、パスワードを設定してください。\n\n${url}\n\n` +
      `この URL の期限は ${expiresAt}(日本時間)までです。\n` +
      'このメールが複数届いた場合は、最新のメールのリンクだけが使えます。\n' +
      '心当たりがない場合は、このメールを破棄してください。\n',
  });

export const passwordInitialMail = linkMail(
  'パスワードの設定のご案内',
  'グループウェアを使い始めるための、パスワードの設定のご案内です。',
);

export const passwordResetMail = linkMail(
  'パスワードの再設定のご案内',
  'パスワードの再設定のご案内です。',
);

export const passwordChangedMail = defineMailTemplate({
  subject: 'パスワードが設定されました',
  params: { changedAt: mailField.dateTime(), url: mailField.url() },
  body: ({ changedAt, url }) =>
    `${changedAt}(日本時間)に、パスワードが設定されました。\n\n` +
    '心当たりがない場合は、テナント管理者に連絡し、次の URL からパスワードを再設定してください。\n\n' +
    `${url}\n`,
});
