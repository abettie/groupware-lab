import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { fieldErrorMessage, toFieldErrorCode } from './field-error.ts';

function firstIssue(schema: z.ZodType, value: unknown): z.core.$ZodIssue {
  const issue = schema.safeParse(value, { reportInput: true }).error?.issues[0];
  if (!issue) throw new Error('issue がありません');
  return issue;
}

describe('項目のエラー', () => {
  it.each([
    [z.string().min(1), '', 'required', '入力してください'],
    [z.string(), undefined, 'required', '入力してください'],
    [z.string(), null, 'required', '入力してください'],
    [z.number(), '', 'required', '入力してください'],
    [z.enum(['a']), null, 'required', '入力してください'],
    [z.iso.date(), '', 'required', '入力してください'],
    [z.string().min(8), 'abc', 'too_short', '8 文字以上で入力してください'],
    [z.string().length(4), 'abc', 'too_short', '4 文字で入力してください'],
    [z.string().max(200), 'a'.repeat(201), 'too_long', '200 文字以内で入力してください'],
    [z.number().min(1), 0, 'too_small', '1 以上の値を入力してください'],
    [z.number().positive(), 0, 'too_small', '0 より大きい値を入力してください'],
    [z.number().max(10), 11, 'too_large', '10 以下の値を入力してください'],
    [z.array(z.string()).min(3), [], 'too_few', '3 件以上選んでください'],
    [z.array(z.string()).max(1), ['a', 'b'], 'too_many', '1 件以下で選んでください'],
    [z.number(), 'x', 'invalid', '正しい形式で入力してください'],
    [z.email(), 'x', 'invalid', '正しい形式で入力してください'],
  ])('%#: %s', (schema, value, code, message) => {
    const issue = firstIssue(schema, value);

    expect(toFieldErrorCode(issue)).toBe(code);
    expect(fieldErrorMessage(issue)).toBe(message);
  });

  it('独自の検査は schema の文を使う', () => {
    const schema = z.string().refine(() => false, '終了は開始より後にしてください');

    expect(toFieldErrorCode(firstIssue(schema, 'a'))).toBe('invalid');
    expect(fieldErrorMessage(firstIssue(schema, 'a'))).toBe('終了は開始より後にしてください');
  });

  it('reportInput がなければ、型の誤りを未入力とは決めない', () => {
    const issue = z.string().safeParse(1).error?.issues[0];

    expect(issue && toFieldErrorCode(issue)).toBe('invalid');
  });
});
