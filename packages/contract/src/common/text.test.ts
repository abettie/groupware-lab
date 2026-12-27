import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toFieldErrorCode } from './field-error.ts';
import { HttpUrl, nullIfEmpty } from './text.ts';

const schema = nullIfEmpty(z.url().max(30));

describe('nullIfEmpty', () => {
  it.each([null, '', '  ', '\u3000'])('%j は null にする', (value) => {
    expect(schema.parse(value)).toBeNull();
  });

  it('値があれば中の schema で検証する', () => {
    expect(schema.parse('https://example.com/')).toBe('https://example.com/');
  });

  it.each([
    ['x', 'invalid'],
    [`https://example.com/${'a'.repeat(20)}`, 'too_long'],
  ])('誤りの code は中の schema のものにする: %s', (value, code) => {
    const issue = schema.safeParse(value, { reportInput: true }).error?.issues[0];

    expect(issue && toFieldErrorCode(issue)).toBe(code);
  });
});

describe('HttpUrl', () => {
  it.each(['http://example.com', 'https://example.com/a?b=1'])('%s は通す', (value) => {
    expect(HttpUrl.parse(value)).toBe(value);
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'ftp://example.com',
    'http:example.com',
    'example.com',
    `https://example.com/${'a'.repeat(2000)}`,
  ])('%s は拒む', (value) => {
    expect(HttpUrl.safeParse(value).success).toBe(false);
  });

  const ofLength = (length: number) => 'https://example.com/'.padEnd(length, 'a');

  it('2000 文字まで通し、前後の空白は除く', () => {
    expect(HttpUrl.parse(ofLength(2000))).toBe(ofLength(2000));
    expect(HttpUrl.parse(`  ${ofLength(2000)}  `)).toBe(ofLength(2000));
  });

  it.each([2001, 1_000_000])('%d 文字は長いとして拒む', (length) => {
    const { error } = HttpUrl.safeParse(ofLength(length), { reportInput: true });

    expect(error?.issues.map(toFieldErrorCode)).toEqual(['too_long']);
  });

  it('nullIfEmpty と組み合わせて、任意の欄にする', () => {
    const optional = nullIfEmpty(HttpUrl);

    expect(optional.parse('')).toBeNull();
    expect(optional.parse('https://example.com/')).toBe('https://example.com/');
    expect(optional.safeParse('javascript:alert(1)').success).toBe(false);
  });
});
