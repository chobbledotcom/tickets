// effects: pure
/**
 * Naming the payment rows that stand in for a charge rather than record a
 * checkout. Pure and dependency-free: both anchor minting and reference reading
 * must recognise an anchor. Neither needs to import the other.
 */

import { type SqlStatement, sql, sqlJoin, sqlLiteral } from "#db/sql.ts";

const ANCHOR_SESSION_PREFIX = "legacy:";

/** The older spelling, from before anchors were minted for legacy charges
 *  generally. Still recognised because such rows are still out there. */
const LEGACY_MERGE_SESSION_PREFIX = "legacy-merge:";

const ANCHOR_SESSION_PREFIXES = [
  ANCHOR_SESSION_PREFIX,
  LEGACY_MERGE_SESSION_PREFIX,
] as const;

/** The session id of one attendee's anchor for one charge. Both parts are
 *  needed. The attendee alone clashes if their legacy charge is replaced. The
 *  charge alone makes two people who share it fight over one row when claimed
 *  separately. */
export const anchorSessionId = (attendeeId: number, index: string): string =>
  `${ANCHOR_SESSION_PREFIX}${attendeeId}:${index}`;

/** Whether this row stands in for a charge rather than recording a checkout.
 *  Anchors carry no real payment session, so anything comparing a claim's rows
 *  against a loaded reference list must know they are left out on purpose. */
export const isAnchorSession = (sessionId: string): boolean =>
  ANCHOR_SESSION_PREFIXES.some((prefix) => sessionId.startsWith(prefix));

/** SQL condition matching the same stored anchor spellings as
 * {@link isAnchorSession}. The column expression comes from our own query. */
export const paymentAnchorSessionCondition = (
  column: SqlStatement,
): SqlStatement =>
  sql`(${sqlJoin(
    ANCHOR_SESSION_PREFIXES.map(
      (prefix) => sql`${column} LIKE ${sqlLiteral(`${prefix}%`)}`,
    ),
    sql` OR `,
  )})`;
