import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toFieldErrorCode } from './field-error.ts';
import { nullIfEmpty } from './text.ts';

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
