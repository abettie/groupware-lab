import { randomBytes } from 'node:crypto';

export interface SecretReader {
  get(name: string): Promise<string | undefined>;
}

export interface SecretStore extends SecretReader {
  /** 既存の値は上書きしない。すでにあれば error */
  create(name: string, value: string): Promise<void>;
}

export function generatePassword(): string {
  return randomBytes(32).toString('base64url');
}
