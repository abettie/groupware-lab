import { describe, expect, it } from 'vitest';
import { assignableRoles, permissions, permissionsOf, type AssignableRole } from './permission.ts';

const combinations: AssignableRole[][] = [
  [],
  ['announcer'],
  ['tenant_admin'],
  ['announcer', 'tenant_admin'],
];

/** auth-and-permissions.md 5.2 の表。列は一般、お知らせ担当、テナント管理者。実装の表からは作らない */
const table: [permission: string, member: boolean, announcer: boolean, admin: boolean][] = [
  ['schedule.use', true, true, true],
  ['facility.use', true, true, true],
  ['poll.use', true, true, true],
  ['bbs.use', true, true, true],
  ['announcement.use', true, true, true],
  ['message.use', true, true, true],
  ['circular.use', true, true, true],
  ['file.use', true, true, true],
  ['contact.use', true, true, true],
  ['survey.use', true, true, true],
  ['attendance.use', true, true, true],
  ['directory.use', true, true, true],
  ['announcement.publish', false, true, true],
  ['facility.manage', false, false, true],
  ['user.manage', false, false, true],
  ['organization.manage', false, false, true],
  ['audit.read', false, false, true],
];

describe('permissionsOf', () => {
  it('表の権限と、定義した権限が一致する', () => {
    expect([...permissions].sort()).toEqual(table.map(([permission]) => permission).sort());
    expect(assignableRoles).toEqual(['announcer', 'tenant_admin']);
  });

  it.each(table)('%s', (permission, member, announcer, admin) => {
    const allowed = combinations.map((assigned) =>
      (permissionsOf(assigned) as ReadonlySet<string>).has(permission),
    );

    // なし、announcer、tenant_admin、両方。複数のロールは合計
    expect(allowed).toEqual([member, announcer, admin, announcer || admin]);
  });

  it('テナント管理者は、すべての権限を持つ', () => {
    expect(permissionsOf(['tenant_admin'])).toEqual(new Set(permissions));
  });

  it('Set は、呼び出しの間で共有しない', () => {
    permissionsOf([]).add('audit.read');

    expect(permissionsOf([]).has('audit.read')).toBe(false);
  });
});
