// users の読み書き(docs/design/detail/user-admin.md)。認可は確かめないので、
// 変更は lockUserAdmin か lockUserChange を呼んだ transaction の中で使う。
// 行の lock の順は users → user_tokens → user_credentials
import { randomUUID } from 'node:crypto';
import { LoginId } from '@groupware-lab/contract/auth';
import type { UserListOutput, UserListQuery, UserOutput } from '@groupware-lab/contract/user';
import { and, asc, eq, exists, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { containsText, type TenantDb, type TenantTx } from '../db/index.ts';
import { AppError, decodeCursor, encodeCursor } from '../http/index.ts';
import type { TenantContext } from '../tenant/index.ts';
import { revokePasswordLinks } from './password-links.ts';
import { userCredentials } from './schema/credentials.ts';
import { userRoles } from './schema/roles.ts';
import { users } from './schema.ts';
import { normalizeRoles } from './user-roles.ts';

/** 並びに使う値。ログイン ID は一意 */
const Position = z.strictObject({ loginId: LoginId });

const others = alias(users, 'others');

const statusConditions = {
  invited: and(isNull(users.disabledAt), isNull(userCredentials.userId)),
  active: and(isNull(users.disabledAt), isNotNull(userCredentials.userId)),
  disabled: isNotNull(users.disabledAt),
};

/** パスワードの hash と stamp は読まない。credentials は行の有無だけを使う */
function selectUsers(db: TenantDb | TenantTx) {
  const sameEmail = db
    .select({ one: sql`1` })
    .from(others)
    .where(
      and(
        sql`lower(${others.email}) = lower(${users.email})`,
        ne(others.id, users.id),
        isNull(others.disabledAt),
      ),
    );
  return db
    .select({
      id: users.id,
      loginId: users.loginId,
      displayName: users.displayName,
      email: users.email,
      phoneNumber: users.phoneNumber,
      disabledAt: users.disabledAt,
      credentialUserId: userCredentials.userId,
      sharesEmail: sql<boolean>`${exists(sameEmail)}`,
      createdAt: users.createdAt,
      version: users.version,
    })
    .from(users)
    .leftJoin(userCredentials, eq(userCredentials.userId, users.id))
    .$dynamic();
}

type Row = Awaited<ReturnType<typeof selectUsers>>[number];

/** 行ごとに問い合わせないように、ロールはまとめて読む */
async function toOutputs(db: TenantDb | TenantTx, rows: readonly Row[]): Promise<UserOutput[]> {
  if (rows.length === 0) return [];
  const ids = rows.map(({ id }) => id);
  const assigned = await db
    .select({ userId: userRoles.userId, role: userRoles.role })
    .from(userRoles)
    .where(inArray(userRoles.userId, ids));
  return rows.map(({ disabledAt, credentialUserId, createdAt, ...row }) => ({
    ...row,
    status: disabledAt !== null ? 'disabled' : credentialUserId === null ? 'invited' : 'active',
    roles: normalizeRoles(assigned.filter((a) => a.userId === row.id).map(({ role }) => role)),
    createdAt: createdAt.toISOString(),
  }));
}

export async function listUsers(
  ctx: TenantContext,
  { q, status, limit, cursor }: UserListQuery,
): Promise<UserListOutput> {
  const after = cursor === undefined ? undefined : decodeCursor(Position, cursor);
  const rows = await selectUsers(ctx.db)
    .where(
      and(
        q === undefined
          ? undefined
          : or(...[users.loginId, users.displayName, users.email].map((c) => containsText(c, q))),
        status && statusConditions[status],
        after && gt(users.loginId, after.loginId),
      ),
    )
    .orderBy(asc(users.loginId))
    // 続きがあるかを知るために、1 件多く読む
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: await toOutputs(ctx.db, page),
    nextCursor: rows.length > limit && last ? encodeCursor({ loginId: last.loginId }) : null,
  };
}

/** いなければ not_found */
export async function findUser(db: TenantDb | TenantTx, userId: string): Promise<UserOutput> {
  const [user] = await toOutputs(db, await selectUsers(db).where(eq(users.id, userId)));
  if (!user) throw new AppError('not_found');
  return user;
}

/** 対象の行を lock して読む。いなければ not_found */
export async function lockUser(tx: TenantTx, userId: string) {
  const [user] = await tx
    .select({
      id: users.id,
      displayName: users.displayName,
      email: users.email,
      phoneNumber: users.phoneNumber,
      disabledAt: users.disabledAt,
      version: users.version,
    })
    .from(users)
    .where(eq(users.id, userId))
    .for('no key update');
  if (!user) throw new AppError('not_found');
  // 行の lock の後の別の文なので、先に終わった設定が見える
  const [credential] = await tx
    .select({ userId: userCredentials.userId })
    .from(userCredentials)
    .where(eq(userCredentials.userId, user.id));
  return { ...user, hasPassword: credential !== undefined };
}

export type LockedUser = Awaited<ReturnType<typeof lockUser>>;

/** 招待中のユーザーを作る。招待は requestPasswordLink で送る */
export async function insertUser(
  ctx: TenantContext,
  tx: TenantTx,
  input: { loginId: string; displayName: string; email: string; phoneNumber: string | null },
): Promise<string> {
  const [user] = await tx
    .insert(users)
    .values({ ...input, createdAt: ctx.now, updatedAt: ctx.now })
    .returning({ id: users.id });
  if (!user) throw new Error('ユーザーを登録できません');
  return user.id;
}

/** lockUser で読んだ行を変える。メールアドレスが変わる場合は、発行済みのリンクも無効にする */
export async function updateUser(
  ctx: TenantContext,
  tx: TenantTx,
  current: LockedUser,
  changes: {
    displayName?: string | undefined;
    email?: string | undefined;
    phoneNumber?: string | null | undefined;
  },
): Promise<void> {
  await tx
    .update(users)
    .set({ ...changes, version: current.version + 1, updatedAt: ctx.now })
    .where(eq(users.id, current.id));
  if (changes.email !== undefined && changes.email !== current.email) {
    await revokePasswordLinks(tx, current.id);
  }
}

/** 無効にして、すべての session と発行済みのリンクを使えなくする。ロールと行は残す */
export async function disableUser(
  ctx: TenantContext,
  tx: TenantTx,
  target: { id: string; version: number },
): Promise<void> {
  await tx
    .update(users)
    .set({ disabledAt: ctx.now, version: target.version + 1, updatedAt: ctx.now })
    .where(eq(users.id, target.id));
  await revokePasswordLinks(tx, target.id);
  // 再び有効にした後も、前の session が使えないようにする
  await tx
    .update(userCredentials)
    .set({ sessionStamp: randomUUID(), updatedAt: ctx.now })
    .where(eq(userCredentials.userId, target.id));
}

export async function enableUser(
  ctx: TenantContext,
  tx: TenantTx,
  target: { id: string; version: number },
): Promise<void> {
  await tx
    .update(users)
    .set({ disabledAt: null, version: target.version + 1, updatedAt: ctx.now })
    .where(eq(users.id, target.id));
}
