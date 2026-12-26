import { describe, expect, it } from 'vitest';
import { formatMails, parseMailsArgs } from './mails.ts';
import type { SentMail } from './ses-messages.ts';

const sent = (Timestamp: string, Subject: string, text = '本文'): SentMail => ({
  Source: 'no-reply@groupware.example.com',
  Destination: { ToAddresses: ['user@example.com'] },
  Subject,
  Body: { text_part: text },
  Timestamp,
});

describe('parseMailsArgs', () => {
  it('指定がなければ 10 件', () => {
    expect(parseMailsArgs([])).toBe(10);
    expect(parseMailsArgs(['3'])).toBe(3);
  });

  it.each([[['0']], [['-1']], [['abc']], [['1.5']], [['10000']], [['1', '2']]])(
    '%j を拒否する',
    (args) => {
      expect(() => parseMailsArgs(args)).toThrow('使い方');
    },
  );
});

describe('formatMails', () => {
  const mails = [
    sent('2026-01-01T00:00:00.000000000Z', '古い'),
    sent('2026-01-01T18:04:05.123456789Z', '新しい', '1行目\n2行目'),
  ];

  it('日本時間の日時、宛先、件名、本文を、新しい順に出す', () => {
    expect(formatMails(mails, 1)).toBe(
      '--- 2026-01-02 03:04:05 (日本時間)\n宛先: user@example.com\n件名: 新しい\n\n1行目\n2行目',
    );
    const all = formatMails(mails, 10);
    expect(all.indexOf('新しい')).toBeLessThan(all.indexOf('古い'));
  });

  it('端末を操作する文字を取り除く', () => {
    const text = formatMails([sent('2026-01-01T00:00:00Z', 'a\u001B[2J', 'b\u0007')], 10);
    expect(text).not.toContain('\u001B');
    expect(text).not.toContain('\u0007');
  });

  it('1 件もない', () => {
    expect(formatMails([], 10)).toBe('メールはありません');
  });
});
