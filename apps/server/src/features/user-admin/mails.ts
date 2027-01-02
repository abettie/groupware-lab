// 新しい宛先、変更した人、氏名、ログイン ID は入れない。前の宛先は、本人のものとは限らない
import { defineMailTemplate } from '../../platform/mail/index.ts';

export const emailChangedMail = defineMailTemplate({
  subject: 'メールアドレスが変更されました',
  params: {},
  body: () =>
    'グループウェアに登録されたメールアドレスが、このアドレスから変更されました。\n\n' +
    '心当たりがない場合は、テナント管理者に連絡してください。\n',
});
