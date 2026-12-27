// ロールと権限の表(docs/design/auth-and-permissions.md 5 章)。権限の規則はここだけに書く

/** DB の user_roles に保存するロール。順序は正規の並び順 */
export const assignableRoles = ['announcer', 'tenant_admin'] as const;
/** member は全員が持つので、保存しない */
export const roles = ['member', ...assignableRoles] as const;

export type AssignableRole = (typeof assignableRoles)[number];
export type Role = (typeof roles)[number];

const everyone = roles;
const publishers = ['announcer', 'tenant_admin'] as const;
const admins = ['tenant_admin'] as const;

/** 権限名と、それを持つロール */
const rolesByPermission = {
  'schedule.use': everyone,
  'facility.use': everyone,
  'facility.manage': admins,
  'poll.use': everyone,
  'bbs.use': everyone,
  'announcement.use': everyone,
  'announcement.publish': publishers,
  'message.use': everyone,
  'circular.use': everyone,
  'file.use': everyone,
  'contact.use': everyone,
  'survey.use': everyone,
  'attendance.use': everyone,
  'directory.use': everyone,
  'user.manage': admins,
  'organization.manage': admins,
  'audit.read': admins,
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof rolesByPermission;

export const permissions = Object.keys(rolesByPermission) as [Permission, ...Permission[]];

/** member の権限に、付けたロールの権限を足したもの。呼ぶたびに新しい Set を返す */
export function permissionsOf(assigned: readonly AssignableRole[]): Set<Permission> {
  const held: readonly Role[] = ['member', ...assigned];
  return new Set(
    permissions.filter((permission) =>
      rolesByPermission[permission].some((role) => held.includes(role)),
    ),
  );
}
