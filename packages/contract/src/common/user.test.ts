import { describe, expect, it } from 'vitest';
import { formatUserName, UserSummary } from './user.ts';

describe('UserSummary', () => {
  it('無効な利用者には（無効）を付ける', () => {
    expect(formatUserName({ displayName: '山田', isDisabled: false })).toBe('山田');
    expect(formatUserName({ displayName: '山田', isDisabled: true })).toBe('山田（無効）');
  });

  it('id は UUID だけを通す', () => {
    const user = { id: 'x', displayName: '山田', isDisabled: false };

    expect(UserSummary.safeParse(user).success).toBe(false);
  });
});
