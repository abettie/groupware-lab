import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  auditEntrySchema,
  auditField,
  controlAuditActions,
  defineAuditActions,
  tenantAuditActions,
  type AuditEntry,
} from './audit.ts';

const id = '0193f2c4-7d1e-7a55-9c1b-3f0f8f6f2a10';

describe('defineAuditActions', () => {
  const base = { label: 'x', target: null, fields: {} };

  it.each(['login', 'Auth.login', 'auth.login.x', 'auth.', 'auth.login2'])(
    '操作名 %s は throw する',
    (name) => {
      expect(() => defineAuditActions({ [name]: base })).toThrow('操作名');
    },
  );

  it('target の形式が違えば throw する', () => {
    expect(() => defineAuditActions({ 'a.b': { ...base, target: 'User' } })).toThrow('対象');
  });

  it.each([
    'password',
    'passwd',
    'clientSecret',
    'resetToken',
    'passwordHash',
    'cookie',
    'sessionId',
    'credential',
    'authorization',
    'apiKey',
    'api_key',
    'body',
    'content',
    'answer',
    'comment',
    'subject',
    'signature',
    'downloadURL',
  ])('項目名 %s は throw する', (key) => {
    const fields = { [key]: auditField.flag() };

    expect(() => defineAuditActions({ 'a.b': { ...base, fields } })).toThrow('残せない名前');
  });

  it('auditField を通らない schema は型の error', () => {
    const define = () =>
      // @ts-expect-error z.string() は直接渡せない
      defineAuditActions({ 'a.b': { ...base, fields: { memo: z.string() } } });

    expect(define).not.toThrow();
  });
});

describe('auditField', () => {
  it.each(['', 'a'.repeat(255), 'a\nb', 'a\rb', 'a\u0000b', 'a\u2028b'])(
    'name は %j を拒否する',
    (value) => {
      expect(auditField.name().safeParse(value).success).toBe(false);
    },
  );

  it('name はメールアドレスと日本語を通す', () => {
    for (const value of ['a@example.com', '会議室 A', 'a'.repeat(254)]) {
      expect(auditField.name().safeParse(value).success).toBe(true);
    }
  });

  it('change は before と after だけで、null を許す', () => {
    const change = auditField.change(auditField.count());

    expect(change.safeParse({ before: null, after: 1 }).success).toBe(true);
    expect(change.safeParse({ before: 0 }).success).toBe(false);
    expect(change.safeParse({ before: 0, after: -1 }).success).toBe(false);
    expect(change.safeParse({ before: 0, after: 1, other: 1 }).success).toBe(false);
  });

  it('ids は 1000 件まで', () => {
    expect(auditField.ids().safeParse(Array(1001).fill(id)).success).toBe(false);
  });
});

describe('auditEntrySchema', () => {
  const succeeded = auditEntrySchema(tenantAuditActions['auth.login_succeeded']);
  const failed = auditEntrySchema(tenantAuditActions['auth.login_failed']);

  it('項目がなければ detail を省ける', () => {
    expect(succeeded.parse({ targetId: id })).toEqual({ targetId: id, detail: {} });
  });

  it('余分な項目と、形式の違いは拒否する', () => {
    for (const value of [
      {},
      { targetId: 'x' },
      { targetId: null },
      { targetId: id, extra: 1 },
      { targetId: id, detail: { extra: 1 } },
    ]) {
      expect(succeeded.safeParse(value).success).toBe(false);
    }
  });

  it('targetOptional は null を許すが、省略は許さない', () => {
    const detail = { reason: 'rate_limited' };

    expect(failed.safeParse({ targetId: null, detail }).success).toBe(true);
    expect(failed.safeParse({ detail }).success).toBe(false);
  });

  it('型は操作ごとに決まる', () => {
    type Entry = AuditEntry<typeof tenantAuditActions>;
    const entries: Entry[] = [
      { action: 'auth.login_succeeded', targetId: id },
      { action: 'auth.login_failed', targetId: null, detail: { reason: 'user_disabled' } },
      {
        action: 'user.role_changed',
        targetId: id,
        detail: { roles: { before: [], after: ['tenant_admin'] } },
      },
    ];
    // @ts-expect-error targetId は省けない
    const missing: Entry = { action: 'auth.login_failed', detail: { reason: 'rate_limited' } };
    // @ts-expect-error detail は省けない
    const noDetail: Entry = { action: 'user.role_changed', targetId: id };

    expect([...entries, missing, noDetail]).toHaveLength(5);
    expectTypeOf<keyof typeof controlAuditActions>().toExtend<`${string}.${string}`>();
  });
});
