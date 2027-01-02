import { describe, expect, it } from 'vitest';
import { PhoneNumber } from './common/phone.ts';
import { SearchText } from './common/search.ts';
import { ChangeUserStatusInput, CreateUserInput, UpdateUserInput, UserListQuery } from './user.ts';

const create = { loginId: 'taro', displayName: '山田太郎', email: 'taro@example.com' };

describe('ユーザーの管理の入力', () => {
  it.each(['roles', 'role', 'disabledAt', 'tenantId', 'id', 'status', 'version'])(
    '登録は %s を受け付けない',
    (key) => {
      expect(CreateUserInput.safeParse({ ...create, [key]: 'x' }).success).toBe(false);
    },
  );

  it.each(['roles', 'role', 'loginId', 'disabledAt', 'tenantId', 'id', 'status'])(
    '変更は %s を受け付けない',
    (key) => {
      expect(UpdateUserInput.safeParse({ version: 1, [key]: 'x' }).success).toBe(false);
    },
  );

  it.each([0, -1, 1.5, 2 ** 31, '1', undefined])('version の %j は拒む', (version) => {
    expect(UpdateUserInput.safeParse({ version }).success).toBe(false);
    expect(ChangeUserStatusInput.safeParse({ version }).success).toBe(false);
  });

  it('version は DB の integer の最大まで', () => {
    expect(ChangeUserStatusInput.safeParse({ version: 2 ** 31 - 1 }).success).toBe(true);
  });

  it('変更で省いた項目は、値を作らない', () => {
    expect(UpdateUserInput.parse({ version: 1 })).toEqual({ version: 1 });
  });

  it.each([null, '', '  '])('電話番号の %j は null にする', (phoneNumber) => {
    expect(UpdateUserInput.parse({ version: 1, phoneNumber })).toEqual({
      version: 1,
      phoneNumber: null,
    });
    expect(CreateUserInput.parse({ ...create, phoneNumber }).phoneNumber).toBeNull();
  });
});

describe('PhoneNumber', () => {
  it.each(['03-1234-5678', '+81 (3) 1234', '1', '1'.repeat(30)])('%s は通す', (value) => {
    expect(PhoneNumber.parse(`  ${value}  `)).toBe(value);
  });

  it.each(['03-1234-567a', '内線12', '１２３', '1\n2', '1'.repeat(31), '1'.repeat(1000), ''])(
    '%j は拒む',
    (value) => {
      expect(PhoneNumber.safeParse(value).success).toBe(false);
    },
  );
});

describe('検索語', () => {
  it.each(['', '   '])('%j は指定なしにする', (q) => {
    expect(UserListQuery.parse({ q }).q).toBeUndefined();
  });

  it('前後の空白を除き、NFC にそろえる', () => {
    expect(SearchText.parse(' \u304B\u3099 ')).toBe('\u304C');
  });

  it('100 文字まで', () => {
    expect(SearchText.parse('a'.repeat(100))).toHaveLength(100);
    expect(SearchText.safeParse('a'.repeat(101)).success).toBe(false);
    expect(SearchText.safeParse('a'.repeat(1_000_000)).success).toBe(false);
  });

  it('制御文字は拒む', () => {
    expect(SearchText.safeParse('a\u0000b').success).toBe(false);
  });
});
