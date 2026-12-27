import { eq } from 'drizzle-orm';
import type { ControlDb, ControlTx } from '../../db/control.ts';
import type { SessionLimits } from '../limits.ts';
import { deleteSurplusSessions, liveSession, newSession } from '../sessions.ts';
import { systemSessions } from './control-schema.ts';

/** cookie の名前(`__Host-` を付ける前)。テナントの利用者と分ける */
export const SYSTEM_COOKIE = 'system-session';

export async function createSystemSession(
  tx: ControlTx,
  admin: { systemAdminId: string; sessionStamp: string },
  now: Date,
  limits: SessionLimits,
): Promise<string> {
  const { token, columns } = newSession(now, limits);
  await tx.insert(systemSessions).values({ ...admin, ...columns });
  const owner = eq(systemSessions.systemAdminId, admin.systemAdminId);
  await deleteSurplusSessions(tx, systemSessions, owner, columns.tokenHash, limits);
  return token;
}

export async function findSystemSession(
  control: ControlDb,
  tokenHash: Buffer,
  now: Date,
  limits: SessionLimits,
) {
  const [row] = await control
    .select()
    .from(systemSessions)
    .where(liveSession(systemSessions, tokenHash, now, limits));
  return row;
}
