/**
 * Shared pieces of the per-IP attempt tables (`login_attempts`,
 * `token_attempts`). Both key rows by a hashed IP and lock the IP out until a
 * timestamp. The lockout check, expired-row cleanup, atomic attempt recorder,
 * and row clear live here once. Each table keeps its own counting rules inside
 * its own single-statement upsert.
 */

import { hmacHash } from "#crypto/hashing.ts";
import { execute, executeReturningRow } from "#db/client.ts";
import { type PagePart, projectPageRows, readPart } from "#db/fill-together.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlName,
  typedSql,
} from "#db/sql.ts";
import { deleteFrom } from "#db/write.ts";
import { nowMs } from "#shared/now.ts";

type StoredLockout = { lockedUntil: number | null };

/** The tables that lock an IP out. */
type AttemptTable = "login_attempts" | "token_attempts";

/** Build a limiter's attempt recorder from its single-statement upsert.
 * The statement must count the attempt AND
 * decide the lockout inside the database (`INSERT … ON CONFLICT … RETURNING
 * locked_until`). Two attempts arriving at once can then never lose a count
 * the way a read-then-write sequence can. The recorder returns true when
 * the IP is now locked out. */
export const makeAttemptRecorder =
  <T>(
    buildStatement: (values: T) => SqlStatement,
  ): ((values: T) => Promise<boolean>) =>
  async (values: T): Promise<boolean> =>
    (await executeReturningRow<StoredLockout>(buildStatement(values)))
      .lockedUntil !== null;

const lockoutRowStatement = (
  table: AttemptTable,
  hashedIp: string,
): RowsStatement<StoredLockout> =>
  typedSql<RowsStatement<StoredLockout>>(
    sql`SELECT locked_until AS lockedUntil FROM ${sqlName(table)} WHERE ip = ${hashedIp}`,
  );

/** The lockout check as a page part, so callers can batch it with other reads. */
export const lockoutPart = (
  table: AttemptTable,
  hashedIp: string,
): PagePart<boolean> =>
  projectPageRows(lockoutRowStatement(table, hashedIp), ([row]) =>
    lockoutActive(table, hashedIp, row?.lockedUntil),
  );

/** Whether the IP's row in an attempts table holds an active lockout. Reads
 * only the lockout column. A missing row (no attempts yet) reads as not
 * limited, and an expired lockout is cleaned up on the way. */
export const isIpLockedOut = (
  table: AttemptTable,
  hashedIp: string,
): Promise<boolean> => readPart(lockoutPart(table, hashedIp));

/** Build the "forget this IP" action for an attempts table: delete the IP's
 * row (found by its one-way hash). Used on success so legitimate users leave
 * no fingerprint, and by tests to reset state. */
export const clearAttemptsFor =
  (table: AttemptTable): ((ip: string) => Promise<void>) =>
  async (ip: string): Promise<void> => {
    await execute(deleteFrom(tables[table]).where({ ip: await hmacHash(ip) }));
  };

/** Whether a stored lockout is still active. No lockout (or no row) reads as
 * not limited. An expired lockout deletes the row so the next attempt starts
 * fresh. */
export const lockoutActive = async (
  table: AttemptTable,
  hashedIp: string,
  lockedUntil: number | null | undefined,
): Promise<boolean> => {
  if (lockedUntil === null || lockedUntil === undefined) return false;
  if (lockedUntil > nowMs()) return true;
  // Delete only the exact lockout we read: a fresh one written by a
  // concurrent request has a different timestamp and must survive.
  await execute(
    deleteFrom(tables[table]).where({
      ip: hashedIp,
      lockedUntil,
    }),
  );
  return false;
};
