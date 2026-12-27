// 氏名とテナント名は入れない。ログイン ID は、本人がまだ知らない初回のメールだけに書く
import { defineMailTemplate, mailField } from '../mail/index.ts';

const linkText = (lead: string, { url, expiresAt }: { url: string; expiresAt: string }) =>
  `${lead}\n次の URL を開いて、パスワードを設定してください。\n\n${url}\n\n` +
  `この URL の期限は ${expiresAt}(日本時間)までです。\n` +
  'このメールが複数届いた場合は、最新のメールのリンクだけが使えます。\n' +
  '心当たりがない場合は、このメールを破棄してください。\n';

const linkParams = { url: mailField.url(), expiresAt: mailField.dateTime() };

const linkMail = (subject: string, lead: string) =>
  defineMailTemplate({
    subject,
    params: linkParams,
    body: (values) => linkText(lead, values),
  });

const initialMail = (subject: string, lead: string) =>
  defineMailTemplate({
    subject,
    params: { ...linkParams, loginId: mailField.line(64) },
    body: (values) => linkText(`${lead}\nログイン ID: ${values.loginId}\n`, values),
  });

export const passwordInitialMail = initialMail(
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

export const systemPasswordInitialMail = initialMail(
  'システム管理者のパスワードの設定のご案内',
  'システム管理者のパスワードの設定のご案内です。',
);

export const systemPasswordResetMail = linkMail(
  'システム管理者のパスワードの再設定のご案内',
  'システム管理者のパスワードの再設定のご案内です。',
);

export const systemPasswordChangedMail = defineMailTemplate({
  subject: 'システム管理者のパスワードが設定されました',
  params: { changedAt: mailField.dateTime() },
  body: ({ changedAt }) =>
    `${changedAt}(日本時間)に、システム管理者のパスワードが設定されました。\n\n` +
    '心当たりがない場合は、運用者に連絡してください。\n',
});
