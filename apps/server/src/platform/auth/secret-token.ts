// session とパスワードのリンクの秘密の値。256 bit の乱数を渡し、DB には SHA-256 だけを保存する
import { createHash, randomBytes } from 'node:crypto';

export const secretTokenPattern = /^[A-Za-z0-9_-]{43}$/;

export const hashSecretToken = (token: string): Buffer =>
  createHash('sha256').update(token).digest();

export function createSecretToken(): { token: string; tokenHash: Buffer } {
  const token = randomBytes(32).toString('base64url');
  return { token, tokenHash: hashSecretToken(token) };
}
