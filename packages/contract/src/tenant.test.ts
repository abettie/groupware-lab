import { describe, expect, it } from 'vitest';
import { CreateTenantInput } from './tenant.ts';

const input = {
  code: 'example',
  name: '例',
  initialAdmin: { displayName: '管理者', loginId: 'admin', email: 'admin@example.com' },
};

describe('CreateTenantInput', () => {
  it('前後の空白を除き、コードとログイン ID は小文字に、名前は NFC にする', () => {
    const parsed = CreateTenantInput.parse({
      code: ' Example ',
      name: ' が ',
      initialAdmin: {
        displayName: ' 管理者 ',
        loginId: ' Admin ',
        email: ' admin@example.com ',
      },
    });

    expect(parsed).toEqual({ ...input, name: 'が' });
  });

  it('名前は 100 文字まで', () => {
    expect(CreateTenantInput.safeParse({ ...input, name: 'a'.repeat(100) }).success).toBe(true);
    for (const name of ['a'.repeat(101), '', '\u0000', 'a\u202Eb']) {
      expect(CreateTenantInput.safeParse({ ...input, name }).success).toBe(false);
    }
  });
});
