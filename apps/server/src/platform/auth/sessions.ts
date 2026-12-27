// session。cookie の token は乱数で、DB には SHA-256 だけを保存する
import { and, desc, eq, gt, inArray, lte, ne } from 'drizzle-orm';
import type { ControlDb, ControlTx } from '../db/control.ts';
import type { HostCookies } from '../http/index.ts';
import { sessions } from './control-schema.ts';
import type { AuthLimits } from './limits.ts';
import { createSecretToken, hashSecretToken, secretTokenPattern } from './secret-token.ts';

/** cookie の名前(`__Host-` を付ける前) */
const COOKIE = 'session';
/** cookie の token の hash。形式が違えば、DB を見ないで undefined */
export function readSessionHash(cookies: HostCookies): Buffer | undefined {
  const token = cookies.get(COOKIE);
  return token !== undefined && secretTokenPattern.test(token) ? hashSecretToken(token) : undefined;
}

export function setSessionCookie(cookies: HostCookies, token: string, limits: AuthLimits): void {
  cookies.set(COOKIE, token, Math.floor(limits.session.maxAgeMs / 1000));
}

export function deleteSessionCookie(cookies: HostCookies): void {
  cookies.delete(COOKIE);
}

/** 新しい session を作り、cookie に入れる token を返す。上限を超えた古いものは消す */
export async function createSession(
  tx: ControlTx,
  user: { tenantId: string; userId: string; sessionStamp: string },
  now: Date,
  limits: AuthLimits,
): Promise<string> {
  const { token, tokenHash } = createSecretToken();
  await tx.insert(sessions).values({
    ...user,
    tokenHash,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + limits.session.maxAgeMs),
  });
  await deleteSurplusSessions(tx, user, tokenHash, limits);
  return token;
}

/** 同じ人の、新しい方から上限を超える分を消す。今作ったものは残す */
async function deleteSurplusSessions(
  tx: ControlTx,
  { tenantId, userId }: { tenantId: string; userId: string },
  created: Buffer,
  { session }: AuthLimits,
): Promise<void> {
  const older = tx
    .select({ tokenHash: sessions.tokenHash })
    .from(sessions)
    .where(
      and(
        eq(sessions.tenantId, tenantId),
        eq(sessions.userId, userId),
        ne(sessions.tokenHash, created),
      ),
    )
    .orderBy(desc(sessions.createdAt), desc(sessions.tokenHash))
    .offset(session.maxPerUser - 1);
  // 消す行だけを lock する。並行するログインが消している行は飛ばし、次のログインに任せる
  const surplus = await tx
    .select({ tokenHash: sessions.tokenHash })
    .from(sessions)
    .where(inArray(sessions.tokenHash, older))
    .for('update', { skipLocked: true });
  if (surplus.length === 0) return;
  await tx.delete(sessions).where(
    inArray(
      sessions.tokenHash,
      surplus.map((row) => row.tokenHash),
    ),
  );
}

/** 期限内で、操作のない期限も過ぎていない session */
export async function findSession(
  control: ControlDb,
  tokenHash: Buffer,
  now: Date,
  { session }: AuthLimits,
) {
  const [row] = await control
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        gt(sessions.expiresAt, now),
        gt(sessions.lastSeenAt, new Date(now.getTime() - session.idleMs)),
      ),
    );
  return row;
}

/** 書き込みを減らすため、前の更新から時間がたった場合だけ更新する */
export async function touchSession(
  control: ControlDb,
  { tokenHash, lastSeenAt }: { tokenHash: Buffer; lastSeenAt: Date },
  now: Date,
  { session }: AuthLimits,
): Promise<void> {
  const due = new Date(now.getTime() - session.touchIntervalMs);
  if (lastSeenAt > due) return;
  await control
    .update(sessions)
    .set({ lastSeenAt: now })
    .where(and(eq(sessions.tokenHash, tokenHash), lte(sessions.lastSeenAt, due)));
}

export async function deleteSession(db: ControlDb | ControlTx, tokenHash: Buffer): Promise<void> {
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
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
): Promise<number> {
  const expired = await tx
    .select({ tokenHash: sessions.tokenHash })
    .from(sessions)
    .where(lte(sessions.expiresAt, now))
    .limit(cleanupBatch)
    .for('update', { skipLocked: true });
  if (expired.length === 0) return 0;
  await tx.delete(sessions).where(
    inArray(
      sessions.tokenHash,
      expired.map((row) => row.tokenHash),
    ),
  );
  return expired.length;
}
