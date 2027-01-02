/**
 * Sessions table operations
 */

import { pick } from "@std/collections/pick";
import { hashSessionToken } from "#crypto/hashing.ts";
import type { WrappedKey } from "#crypto/sealed.ts";
import { execute, queryAll, queryOne, type TxScope } from "#db/client.ts";
import {
  cachedPart,
  type FillableRead,
  primaryPart,
  projectPageRows,
  readPart,
} from "#db/fill-together.ts";
import { executeChangedRow } from "#db/guarded-writes.ts";
import { pickedColumns } from "#db/picked-columns.ts";
import {
  createPrimaryCacheRefill,
  runWithPrimaryReads,
} from "#db/primary-reads.ts";
import { notEqual } from "#db/select/expression.ts";
import { from, tableNode } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import type { UserAuthFields } from "#db/users.ts";
import { deleteFrom, insertInto } from "#db/write.ts";
import { ttlCache } from "#fp";
import {
  type CacheInvalidation,
  registerCache,
  registerTableInvalidation,
} from "#shared/cache/registry.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Session, User } from "#types";

/**
 * Session cache with TTL (10 seconds)
 * Reduces DB queries for repeated session lookups within the TTL window.
 * The entry cap matters because misses are cached as null entries. Without a
 * cap, unique junk cookies grow the map without bound.
 */
const SESSION_CACHE_TTL_MS = 10_000;
const SESSION_CACHE_MAX_ENTRIES = 1000;
const sessionCache = ttlCache<string, Session | null>(
  SESSION_CACHE_TTL_MS,
  () => Date.now(),
  SESSION_CACHE_MAX_ENTRIES,
);
const primaryRefill = createPrimaryCacheRefill();

registerCache(() => ({ entries: sessionCache.size(), name: "sessions" }));

/**
 * Get cached session if still valid
 */
const getCachedSession = (token: string): Session | null | undefined => {
  const entry = sessionCache.get(token);
  // A session that expired mid-window is a miss: the DB read that follows
  // overwrites the entry, so it is not served again.
  if (entry && Date.now() > entry.expires) return;
  return entry;
};

/**
 * Cache a session lookup result
 */
const cacheSession = (token: string, session: Session | null): void => {
  sessionCache.put(token, session);
};

/**
 * Clear the entire session cache. Table registration also keeps full resets,
 * restores, and writes able to clear it without importing this module.
 */
const resetSessionCache = (cause: CacheInvalidation = "manual"): void => {
  sessionCache.invalidate();
  primaryRefill.afterInvalidation(cause === "write");
};

registerTableInvalidation(["sessions"], resetSessionCache);

/** The password can change after verification. Check its encrypted hash
 * in the insert so that a stale login cannot outlive the session purge. */
export const createSession = async (
  token: string,
  csrfToken: string,
  expires: number,
  wrappedDataKey: WrappedKey | null,
  user: Pick<User, "id" | "passwordHash">,
): Promise<boolean> => {
  const tokenHash = await hashSessionToken(token);
  const session = {
    csrfToken,
    expires,
    token: tokenHash,
    userId: user.id,
    wrappedDataKey,
  };
  const current = from(tables.users)
    .where({ id: user.id, passwordHash: user.passwordHash })
    .exists();
  const created = await executeChangedRow(
    insertInto(tables.sessions, session, { when: current }),
  );
  if (created) cacheSession(tokenHash, session);
  return created;
};

/** The sessions columns that the by-token and list reads select, from the
 *  table under the word `session`. */
const SESSION_COLUMNS = pickedColumns(
  pick(tableNode(tables.sessions, "session"), [
    "token",
    "csrfToken",
    "expires",
    "wrappedDataKey",
    "userId",
  ]),
).list;

/**
 * Get a session by token (with 10s TTL cache)
 * Token is hashed for database lookup
 */
export const getSession = async (token: string): Promise<Session | null> => {
  const tokenHash = await hashSessionToken(token);

  // Check cache first (using hash as key)
  const cached = getCachedSession(tokenHash);
  if (cached !== undefined) return cached;

  // Query DB and cache result (token column contains the hash)
  const session = await primaryRefill.fetch(() =>
    queryOne<Session>(
      sql`SELECT ${SESSION_COLUMNS} FROM sessions AS session WHERE session.token = ${tokenHash}`,
    ),
  );
  cacheSession(tokenHash, session);
  return session;
};

/** A session and the user it belongs to. `user` is null when the session
 * outlived its user, which the caller reports and clears — never mistake it for
 * a token nobody ever had. */
export type SessionWithUser = {
  readonly session: Session;
  readonly user: UserAuthFields | null;
};

/** The joined row: session columns, plus the user's if one still exists. */
type SessionUserRow = Session & {
  userRowId: number | null;
  adminLevel: UserAuthFields["adminLevel"] | null;
};

const joinedUser = (row: SessionUserRow): UserAuthFields | null =>
  row.userRowId === null
    ? null
    : {
        adminLevel: requireValue(
          row.adminLevel,
          `Session user ${row.userRowId} has no admin level`,
        ),
        id: row.userRowId,
      };

const joinedSessionOrNull = (
  tokenHash: string,
  row: SessionUserRow | undefined,
): SessionWithUser | null => {
  // An unknown token has no row. A deleted user still has a session to clear.
  if (!row) {
    cacheSession(tokenHash, null);
    return null;
  }
  const { adminLevel: _level, userRowId: _userRowId, ...session } = row;
  cacheSession(tokenHash, session);
  return { session, user: joinedUser(row) };
};

/** Read the current role with the session for a caller's shared batch. */
export const sessionWithUserPart = async (token: string) => {
  const tokenHash = await hashSessionToken(token);
  const statement = typedSql<RowsStatement<SessionUserRow>>(
    sql`SELECT ${SESSION_COLUMNS},
              adminUser.id AS userRowId, adminUser.admin_level AS adminLevel
         FROM sessions AS session
         LEFT JOIN users AS adminUser ON adminUser.id = session.user_id
        WHERE session.token = ${tokenHash}`,
  );
  // Revocation on another server does not invalidate this server's cache.
  return primaryPart(
    projectPageRows(statement, ([row]) => joinedSessionOrNull(tokenHash, row)),
  );
};

/** Read the current role with the session. The session cache cannot grant access. */
export const getSessionWithUser = async (
  token: string,
  ...prime: FillableRead[]
): Promise<SessionWithUser | null> => {
  const lookup = await sessionWithUserPart(token);
  const part = prime.length
    ? cachedPart([...prime, ...lookup.reads], lookup.rows)
    : lookup;
  return runWithPrimaryReads(() => readPart(part));
};

/**
 * Delete a session by token
 * Token is hashed before database lookup
 */
export const deleteSession = async (token: string): Promise<void> => {
  const tokenHash = await hashSessionToken(token);
  await execute(deleteFrom(tables.sessions).where({ token: tokenHash }));
};

export const deleteAllSessions = async (tx: TxScope): Promise<void> => {
  await tx.execute(deleteFrom(tables.sessions).everyRow());
};

/**
 * Get all sessions ordered by expiration (newest first)
 */
export const getAllSessions = (): Promise<Session[]> =>
  queryAll<Session>(
    sql`SELECT ${SESSION_COLUMNS} FROM sessions AS session ORDER BY session.expires DESC`,
  );

/**
 * Delete all sessions except the current one
 * Token is hashed before database comparison
 */
export const deleteOtherSessions = async (
  currentToken: string,
): Promise<void> => {
  const tokenHash = await hashSessionToken(currentToken);
  const currentSession = await getSession(currentToken);
  await execute(
    deleteFrom(tables.sessions).where((session) =>
      notEqual(session.token, tokenHash),
    ),
  );

  // Write invalidation clears every entry. Restore the unchanged current
  // session without another database read.
  cacheSession(tokenHash, currentSession);
};
