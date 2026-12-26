import { describe, expect, it } from 'vitest';
import { ErrorOutput, errorMessage, errorMessages } from './error.ts';

describe('errorMessage', () => {
  it('機能の表、共通の表、汎用の文の順に探す', () => {
    expect(errorMessage('not_found', { not_found: '予定がありません' })).toBe('予定がありません');
    expect(errorMessage('not_found', { other: 'x' })).toBe(errorMessages.not_found);
    expect(errorMessage('new_code')).toBe(errorMessages.internal_error);
  });

  it.each(['constructor', 'toString', '__proto__'])('%s でも壊れない', (code) => {
    expect(errorMessage(code, {})).toBe(errorMessages.internal_error);
  });
});

describe('ErrorOutput', () => {
  it('未知の code と項目を通す', () => {
    const body = { error: { code: 'new_code', requestId: 'r', extra: 1 }, more: true };

    expect(ErrorOutput.parse(body)).toEqual({ error: { code: 'new_code', requestId: 'r' } });
  });
});
