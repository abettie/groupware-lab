import { describe, expect, it } from 'vitest';
import { apiRoutes } from './routes.ts';

/** 権限名を使わない API。足すときは、権限が要らない理由を書く */
const withoutPermission: Record<string, [access: string, reason: string]> = {
  'POST /api/auth/login': ['public', 'ログインする前に呼ぶ'],
  'POST /api/auth/logout': ['signed_in', '自分の session を消すだけ'],
  'GET /api/me': ['signed_in', '自分の情報と権限を返すだけ'],
};

describe('apiRoutes', () => {
  it('権限名を使わない API は、理由を書いた一覧のとおり', () => {
    const actual = Object.fromEntries(
      apiRoutes.flatMap(({ method, path, access }) =>
        typeof access === 'string' ? [[`${method.toUpperCase()} ${path}`, access]] : [],
      ),
    );
    const expected = Object.fromEntries(
      Object.entries(withoutPermission).map(([name, [access]]) => [name, access]),
    );

    expect(actual).toEqual(expected);
  });
});
