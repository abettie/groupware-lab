import { z } from 'zod';

export const UserSummary = z.object({
  id: z.uuid(),
  displayName: z.string(),
  isDisabled: z.boolean(),
});
export type UserSummary = z.infer<typeof UserSummary>;

export function formatUserName(user: Pick<UserSummary, 'displayName' | 'isDisabled'>): string {
  return user.isDisabled ? `${user.displayName}（無効）` : user.displayName;
}
