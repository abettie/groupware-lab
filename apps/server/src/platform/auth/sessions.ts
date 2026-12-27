// session。cookie の token は乱数で、DB には SHA-256 だけを保存する。
// table を引数に取る関数は、システム管理者の session(system/sessions.ts)と共有する
import { and, desc, eq, gt, inArray, lte, ne, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { ControlDb, ControlTx } from '../db/control.ts';
import type { HostCookies } from '../http/index.ts';
import { sessions } from './control-schema.ts';
import type { AuthLimits, SessionLimits } from './limits.ts';
import { createSecretToken, hashSecretToken, secretTokenPattern } from './secret-token.ts';

type SessionTable = PgTable &
  Record<'tokenHash' | 'createdAt' | 'lastSeenAt' | 'expiresAt', PgColumn>;

/** cookie の名前(`__Host-` を付ける前) */
const COOKIE = 'session';
/** cookie の token の hash。形式が違えば、DB を見ないで undefined */
export function readSessionHash(cookies: HostCookies, name = COOKIE): Buffer | undefined {
  const token = cookies.get(name);
  return token !== undefined && secretTokenPattern.test(token) ? hashSecretToken(token) : undefined;
}

export function setSessionCookie(
  cookies: HostCookies,
  token: string,
  { maxAgeMs }: SessionLimits,
  name = COOKIE,
): void {
  cookies.set(name, token, Math.floor(maxAgeMs / 1000));
}

export function deleteSessionCookie(cookies: HostCookies, name = COOKIE): void {
  cookies.delete(name);
}

/** 新しい行に入れる token と列 */
export function newSession(now: Date, { maxAgeMs }: SessionLimits) {
  const { token, tokenHash } = createSecretToken();
  const columns = {
    tokenHash,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + maxAgeMs),
  };
  return { token, columns };
}

/** 新しい session を作り、cookie に入れる token を返す。上限を超えた古いものは消す */
export async function createSession(
  tx: ControlTx,
  user: { tenantId: string; userId: string; sessionStamp: string },
  now: Date,
  limits: AuthLimits,
): Promise<string> {
  const { token, columns } = newSession(now, limits.session);
  await tx.insert(sessions).values({ ...user, ...columns });
  const owner = and(eq(sessions.tenantId, user.tenantId), eq(sessions.userId, user.userId));
  await deleteSurplusSessions(tx, sessions, owner, columns.tokenHash, limits.session);
  return token;
}

/** 同じ人の、新しい方から上限を超える分を消す。今作ったものは残す */
export async function deleteSurplusSessions(
  tx: ControlTx,
  table: SessionTable,
  owner: SQL | undefined,
  created: Buffer,
  { maxPerUser }: SessionLimits,
): Promise<void> {
  const older = tx
    .select({ tokenHash: table.tokenHash })
    .from(table)
    .where(and(owner, ne(table.tokenHash, created)))
    .orderBy(desc(table.createdAt), desc(table.tokenHash))
    .offset(maxPerUser - 1);
  // 消す行だけを lock する。並行するログインが消している行は飛ばし、次のログインに任せる
  const surplus = await tx
    .select({ tokenHash: table.tokenHash })
    .from(table)
    .where(inArray(table.tokenHash, older))
    .for('update', { skipLocked: true });
  if (surplus.length === 0) return;
  await tx.delete(table).where(
    inArray(
      table.tokenHash,
      surplus.map((row) => row.tokenHash),
    ),
  );
}

/** 期限内で、操作のない期限も過ぎていない session の条件 */
export const liveSession = (
  table: SessionTable,
  tokenHash: Buffer,
  now: Date,
  { idleMs }: SessionLimits,
) =>
  and(
    eq(table.tokenHash, tokenHash),
    gt(table.expiresAt, now),
    gt(table.lastSeenAt, new Date(now.getTime() - idleMs)),
  );

export async function findSession(
  control: ControlDb,
  tokenHash: Buffer,
  now: Date,
  { session }: AuthLimits,
) {
  const [row] = await control
    .select()
    .from(sessions)
    .where(liveSession(sessions, tokenHash, now, session));
  return row;
}

/** 書き込みを減らすため、前の更新から時間がたった場合だけ更新する */
export async function touchSession(
  control: ControlDb,
  table: SessionTable,
  { tokenHash, lastSeenAt }: { tokenHash: Buffer; lastSeenAt: Date },
  now: Date,
  { touchIntervalMs }: SessionLimits,
): Promise<void> {
  const due = new Date(now.getTime() - touchIntervalMs);
  if (lastSeenAt > due) return;
  await control
    .update(table)
    .set({ lastSeenAt: now })
    .where(and(eq(table.tokenHash, tokenHash), lte(table.lastSeenAt, due)));
}

export async function deleteSession(
  db: ControlDb | ControlTx,
  tokenHash: Buffer,
  table: SessionTable = sessions,
): Promise<void> {
  await db.delete(table).where(eq(table.tokenHash, tokenHash));
}

/** パスワードを設定、変更したときに、その人の session をすべて消す */
export async function deleteUserSessions(
  tx: ControlTx,
  tenantId: string,
  userId: string,
): Promise<void> {
  await tx
    .delete(sessions)
    .where(and(eq(sessions.tenantId, tenantId), eq(sessions.userId, userId)));
}

export async function deleteExpiredSessions(
  tx: ControlTx,
  now: Date,
  { cleanupBatch }: AuthLimits,
  table: SessionTable = sessions,
): Promise<number> {
  const expired = await tx
    .select({ tokenHash: table.tokenHash })
    .from(table)
    .where(lte(table.expiresAt, now))
    .limit(cleanupBatch)
    .for('update', { skipLocked: true });
  if (expired.length === 0) return 0;
  await tx.delete(table).where(
    inArray(
      table.tokenHash,
      expired.map((row) => row.tokenHash),
    ),
  );
  return expired.length;
}
