import type { z } from 'zod';

export const fieldErrorMessages = {
  required: '入力してください',
  too_short: '文字数が足りません',
  too_long: '文字数が多すぎます',
  too_small: '値が小さすぎます',
  too_large: '値が大きすぎます',
  too_few: '選ぶ数が足りません',
  too_many: '選ぶ数が多すぎます',
  invalid: '正しい形式で入力してください',
} as const satisfies Record<string, string>;

export type FieldErrorCode = keyof typeof fieldErrorMessages;

const isEmpty = (value: unknown) => value === undefined || value === null || value === '';

/**
 * 画面と server で同じ判定にするため、parse には { reportInput: true } を付ける。
 * 付けないと、未入力と形式の誤りを区別できないことがある。
 */
export function toFieldErrorCode(issue: z.core.$ZodIssue): FieldErrorCode {
  const empty = 'input' in issue && isEmpty(issue.input);
  switch (issue.code) {
    case 'too_small':
      if (issue.origin === 'string') {
        if (empty || Number(issue.minimum) === 1) return 'required';
        return 'too_short';
      }
      return issue.origin === 'array' || issue.origin === 'set' ? 'too_few' : 'too_small';
    case 'too_big':
      if (issue.origin === 'string') return 'too_long';
      return issue.origin === 'array' || issue.origin === 'set' ? 'too_many' : 'too_large';
    case 'invalid_type':
    case 'invalid_value':
    case 'invalid_format':
      return empty ? 'required' : 'invalid';
    default:
      return 'invalid';
  }
}

export function fieldErrorMessage(issue: z.core.$ZodIssue): string {
  // 独自の検査は、何が誤りかを schema の側だけが知っている
  if (issue.code === 'custom') return issue.message;

  const code = toFieldErrorCode(issue);
  if (issue.code === 'too_small' && code !== 'required') {
    const limit = String(issue.minimum);
    if (code === 'too_short') {
      return issue.exact
        ? `${limit} 文字で入力してください`
        : `${limit} 文字以上で入力してください`;
    }
    if (code === 'too_few') return `${limit} 件以上選んでください`;
    return issue.inclusive === false
      ? `${limit} より大きい値を入力してください`
      : `${limit} 以上の値を入力してください`;
  }
  if (issue.code === 'too_big') {
    const limit = String(issue.maximum);
    if (code === 'too_long') {
      return issue.exact
        ? `${limit} 文字で入力してください`
        : `${limit} 文字以内で入力してください`;
    }
    if (code === 'too_many') return `${limit} 件以下で選んでください`;
    return issue.inclusive === false
      ? `${limit} より小さい値を入力してください`
      : `${limit} 以下の値を入力してください`;
  }
  return fieldErrorMessages[code];
}
