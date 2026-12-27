import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeCursor, encodeCursor } from './cursor.ts';
import { InvalidInputError } from './error.ts';

const Position = z.strictObject({ id: z.string() });

describe('cursor', () => {
  it('作った値を読める', () => {
    const cursor = encodeCursor({ id: '一' });

    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(Position, cursor)).toEqual({ id: '一' });
  });

  it.each([
    'not json',
    encodeCursor({ id: 1 }),
    encodeCursor({ id: 'a', extra: 1 }),
    encodeCursor(null),
    encodeCursor({ id: 'a'.repeat(500) }),
  ])('形が違う値と長すぎる値は 400 の error', (cursor) => {
    expect(() => decodeCursor(Position, cursor)).toThrow(InvalidInputError);
  });
});
