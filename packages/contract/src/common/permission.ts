/** 機能を使う権限の名前(docs/design/auth-and-permissions.md 5.2)。ロールとの対応は T-12 で加える */
export const permissions = [
  'schedule.use',
  'facility.use',
  'facility.manage',
  'poll.use',
  'bbs.use',
  'announcement.use',
  'announcement.publish',
  'message.use',
  'circular.use',
  'file.use',
  'contact.use',
  'survey.use',
  'attendance.use',
  'directory.use',
  'user.manage',
  'organization.manage',
  'audit.read',
] as const;

export type Permission = (typeof permissions)[number];
