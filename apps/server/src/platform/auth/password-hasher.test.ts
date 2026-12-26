import { describe, expect, it } from 'vitest';
import { argon2Hasher } from './password-hasher.ts';

describe('argon2Hasher', () => {
  it('Argon2id を決めた値で使い、検証する', async () => {
    const passwordHash = await argon2Hasher.hash('correct horse battery staple');

    expect(passwordHash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    await expect(argon2Hasher.verify(passwordHash, 'correct horse battery staple')).resolves.toBe(
      true,
    );
    await expect(argon2Hasher.verify(passwordHash, 'correct horse battery stapler')).resolves.toBe(
      false,
    );
  });
});
