import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  createSesMailer,
  defineMailTemplate,
  mail,
  mailField,
  renderMail,
  type Mail,
  type MailTemplate,
} from './index.ts';

const origin = 'https://app.example.com';
const template = defineMailTemplate({
  subject: 'お知らせ',
  params: { url: mailField.url(), at: mailField.dateTime(), name: mailField.line(10) },
  body: ({ url, at, name }) => `${name}\n${at}\n${url}\n`,
});
const params = { url: '/bbs/posts/1', at: new Date('2026-01-01T18:04:00.000Z'), name: '会議室' };
const to = 'user@example.com';

describe('mail', () => {
  it('URL には origin を付け、日時は日本時間にする', () => {
    expect(renderMail(mail(template, to, params), origin)).toEqual({
      to,
      subject: 'お知らせ',
      text: '会議室\n2026年1月2日 3:04\nhttps://app.example.com/bbs/posts/1\n',
    });
  });

  it('fragment と query のある path を許す', () => {
    const url = '/reset?a=1#tenant=abc&token=x_y-z';
    const { text } = renderMail(mail(template, to, { ...params, url }), origin);
    expect(text).toContain(`${origin}${url}\n`);
  });

  it.each([
    '',
    'bbs',
    '//evil.example.com',
    '/\\evil.example.com',
    'https://evil.example.com',
    'javascript:alert(1)',
    '/a b',
    '/a\nb',
    '/a\tb',
    '/a\u0000',
    '/a\u202Eb',
    '/a/../b',
    `/${'a'.repeat(2000)}`,
  ])('url=%j を拒否する', (url) => {
    expect(() => mail(template, to, { ...params, url })).toThrow('url');
  });

  it.each(['', 'a\nb', 'a\r\nBcc: x', 'a\u2028b', 'a\u202Eb', 'a'.repeat(11)])(
    '1 行の文字=%j を拒否する',
    (name) => {
      expect(() => mail(template, to, { ...params, name })).toThrow('name');
    },
  );

  it('正しくない日時を拒否する', () => {
    expect(() => mail(template, to, { ...params, at: new Date('x') })).toThrow('at');
  });

  it('定義にない項目を拒否する', () => {
    const extra = { ...params, secret: 'x' };
    expect(() => mail(template, to, extra)).toThrow('params');
  });

  it.each([
    '',
    'user',
    'a@example.com,b@example.com',
    'a@example.com\r\nBcc: b@example.com',
    'a@example.com\n',
    '<a@example.com>',
    'Name <a@example.com>',
    '利用者@example.com',
    `${'a'.repeat(250)}@example.com`,
  ])('宛先=%j を拒否する', (address) => {
    expect(() => mail(template, address, params)).toThrow('宛先');
  });

  it('エラーに値を含めない', () => {
    expect(() => mail(template, 'secret-value', params)).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('secret') as string }),
    );
    expect(() => mail(template, to, { ...params, url: 'secret-value' })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining('secret') as string }),
    );
  });

  it.each(['', ' ', 'a\nBcc: x', 'a\rb', 'a\u0000', 'a'.repeat(101)])(
    '件名=%j の template を拒否する',
    (subject) => {
      expect(() => defineMailTemplate({ subject, params: {}, body: () => '' })).toThrow('件名');
    },
  );

  it('部品を通さない template と Mail は使えない', () => {
    const forged = { subject: 'a\nb', params: {}, body: () => '' } as unknown as MailTemplate;
    expect(() => mail(forged, to, {})).toThrow('template');
    expect(() => renderMail({} as Mail, origin)).toThrow('mail()');
  });

  it.each(['a@example.com\nBcc: b@example.com', 'Name <a@example.com>', ''])(
    '送信元=%j を拒否する',
    (from) => {
      const options = { region: 'ap-northeast-1', from, appOrigin: origin };
      expect(() => createSesMailer(options)).toThrow('送信元');
    },
  );

  it('型でも、項目の型と許可した部品を確かめる', () => {
    expectTypeOf(template.body)
      .parameter(0)
      .toEqualTypeOf<Readonly<Record<'url' | 'at' | 'name', string>>>();
    // 呼ばずに型だけを確かめる
    const typeOnly = () => {
      // @ts-expect-error 日時には Date を渡す
      mail(template, to, { ...params, at: '2026-01-01' });
      // @ts-expect-error 定義した項目は省けない
      mail(template, to, { url: '/a', at: params.at });
      // @ts-expect-error mailField 以外の schema は使えない
      defineMailTemplate({ subject: 'a', params: { x: z.string() }, body: () => '' });
      // @ts-expect-error Mail は mail() だけが作る
      const forged: Mail = {};
      return forged;
    };
    expectTypeOf(typeOnly).toBeFunction();
  });
});
