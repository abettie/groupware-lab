import { hash, verify } from '@node-rs/argon2';

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(passwordHash: string, password: string): Promise<boolean>;
}

// algorithm は library の既定の Argon2id(enum は型だけなので指定できない。テストで確かめる)
const options = { memoryCost: 19456, timeCost: 2, parallelism: 1 };

/** hash の枠を通らないので、ops とテストだけが使う。API の処理では使わない */
export const hashPassword = (password: string): Promise<string> => hash(password, options);

export const argon2Hasher: PasswordHasher = {
  hash: hashPassword,
  verify: (passwordHash, password) => verify(passwordHash, password),
};
