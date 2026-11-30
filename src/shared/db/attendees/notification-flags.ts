/**
 * The pending-notification flags on an attendee row: one flag per external
 * send a booking owes. `email_pending` is the buyer's confirmation email.
 * `webhooks_pending` is the listing's registration webhooks. The booking sets
 * its flags in the same atomic batch that creates it. Each send clears its
 * own flag only when the far side accepts the message. A failed send or a
 * crash leaves the flag up, so the admin sees the odd state.
 *
 * The stored value also says who the booking came from, which colours the
 * admin badge. A person who booked online shows red. A person an admin added
 * by hand shows orange.
 */

import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import {
  executeBatch,
  queryOne,
  resultRows,
  withTransaction,
} from "#db/client.ts";
import { among, greaterThan } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { type Changes, type ColumnName, update } from "#db/write.ts";
import { requireValue } from "#shared/required-value.ts";
import type { Attendee } from "#types";

/** The stored value of a pending-notification flag. */
export type PendingNotificationFlag = 0 | 1 | 2;

/** The flag values and what each means on the admin badge. */
export const PENDING_NOTIFICATION = {
  /** A send is owed for a person an admin added by hand (orange badge). */
  admin: 2,
  /** No send is owed. */
  none: 0,
  /** A send is owed for a person who booked online (red badge). */
  online: 1,
} as const satisfies Record<string, PendingNotificationFlag>;

/** The sides a booking can owe, one flag each, in the order the claim reads
 * and the settle writes them. */
export const PENDING_NOTIFICATION_SIDES = ["email", "webhooks"] as const;

/** Which flag a statement clears. */
export type PendingNotificationSide =
  (typeof PENDING_NOTIFICATION_SIDES)[number];

/** The flag column each side owns. */
const FLAG_COLUMN = {
  email: "emailPending",
  webhooks: "webhooksPending",
} as const satisfies Record<PendingNotificationSide, ColumnName<"attendees">>;

/** The change that sets one side's flag. */
const flagChange = (
  side: PendingNotificationSide,
  value: PendingNotificationFlag,
): Changes<"attendees"> => ({ [FLAG_COLUMN[side]]: value });

/** Zero one side's flag for the given attendees. Touches rows whose flag is
 * up, and is what a send runs after its far side accepted. */
export const clearPendingFlagStatement = (
  side: PendingNotificationSide,
  attendeeIds: readonly number[],
): SqlStatement =>
  update(tables.attendees, flagChange(side, PENDING_NOTIFICATION.none)).where(
    (attendee) => [
      among(attendee.id, attendeeIds),
      greaterThan(attendee[FLAG_COLUMN[side]], 0),
    ],
  );

/** Write one side's flag back to the value the claim found. Touches rows
 * whose flag is down, and is what releases a recovery's claim. The captured
 * value keeps an admin-added line's orange badge from turning red. */
export const restorePendingFlagStatement = (
  side: PendingNotificationSide,
  attendeeIds: readonly number[],
  value: PendingNotificationFlag,
): SqlStatement =>
  update(tables.attendees, flagChange(side, value)).where({
    [FLAG_COLUMN[side]]: PENDING_NOTIFICATION.none,
    id: attendeeIds,
  });

/** One side a recovery claimed, with the flag value the claim found. The
 * restore writes this value back, so a refused or failed send keeps the
 * badge's who-owes-this colour. */
export type ClaimedNotificationSide = {
  side: PendingNotificationSide;
  previous: PendingNotificationFlag;
};

/** Claim an attendee's outstanding pending-notification flags for one
 * recovery. The read and the write share one transaction, so the captured
 * values are the values the claim zeroed. A recovery that races another
 * finds nothing outstanding and claims nothing, so only one of the two
 * queues external sends. */
export const claimOutstandingNotificationFlags = async (
  attendeeId: number,
): Promise<ClaimedNotificationSide[]> =>
  withTransaction(async (tx) => {
    const read = await tx.execute(
      sql`SELECT email_pending AS email, webhooks_pending AS webhooks FROM attendees WHERE id = ${attendeeId}`,
    );
    const row =
      resultRows<Record<PendingNotificationSide, PendingNotificationFlag>>(
        read,
      )[0];
    if (row === undefined) return [];
    const claimed = PENDING_NOTIFICATION_SIDES.filter(
      (side) => row[side] > 0,
    ).map((side) => ({ previous: row[side], side }));
    if (claimed.length > 0) {
      await tx.execute(
        update(tables.attendees, {
          emailPending: PENDING_NOTIFICATION.none,
          webhooksPending: PENDING_NOTIFICATION.none,
        }).where({ id: attendeeId }),
      );
    }
    return claimed;
  });

/** Put one recovery's claimed sides back to the values the claim found. The
 * claim flipped them down as a lease for sends that never ran, so the flags
 * must keep saying a send is owed. Unclaimed sides stay untouched. */
export const restoreClaimedNotificationFlags = (
  attendeeId: number,
  claimed: readonly ClaimedNotificationSide[],
): Promise<unknown> =>
  executeBatch(
    claimed.map(({ previous, side }) =>
      restorePendingFlagStatement(side, [attendeeId], previous),
    ),
  );

/** SQL for "a listing this attendee booked currently collects an email".
 * The badge and the count share it, so they cannot disagree.
 * `attendeeRef` names the alias the attendee columns read through at the
 * call site. `listingRef` optionally names the row's own booking listing.
 * A read whose row stands for one booking passes it, so the badge asks
 * about that booking's listing alone. An attendee-wide read omits it, so
 * the badge asks about every positive booking the person holds. Writes
 * store the contact fields as the parser's own trimmed tokens. The read
 * splits the stored value on commas and trims each token of spaces and
 * non-breaking spaces. A padded value still reads as its tokens. A
 * token with an inner space never matches. Ghost lines (quantity 0) are
 * not bookings. */
export const emailOwedSql = (
  attendeeRef: string,
  listingRef?: SqlStatement,
): SqlStatement => sql`EXISTS (
  SELECT 1 FROM listing_attendees AS owed_line
  JOIN listings AS owed_listing ON owed_listing.id = owed_line.listing_id
  WHERE owed_line.attendee_id = ${sqlName(`${attendeeRef}.id`)}
    AND owed_line.quantity > 0${
      listingRef === undefined
        ? sql``
        : sql`\n    AND owed_line.listing_id = ${listingRef}`
    }
    AND EXISTS (
      WITH RECURSIVE owed_field(rest, field) AS (
        SELECT owed_listing.fields || ',', ''
        UNION ALL
        SELECT substr(rest, instr(rest, ',') + 1),
               trim(substr(rest, 1, instr(rest, ',') - 1), ' ' || CHAR(160))
        FROM owed_field
        WHERE instr(rest, ',') > 0
      )
      SELECT 1 FROM owed_field WHERE field = 'email'
    )
)`;

/** An owed-email projection for one alias: the attendee columns read through
 *  `attendeeRef`, optionally constrained to the row's own `listingRef`. */
export type EmailOwedProjection = (
  attendeeRef: string,
  listingRef?: SqlStatement,
) => SqlStatement;

/** The `email_owed` column every attendee read projects beside the stored
 *  flag. All readers share it, so the badges cannot disagree across reads.
 *  `listingRef` scopes the rule to the row's own booking, exactly as
 *  {@link emailOwedSql} scopes it. */
export const emailOwedColumn: EmailOwedProjection = (attendeeRef, listingRef) =>
  sql`(CASE WHEN ${sqlName(`${attendeeRef}.email_pending`)} > 0 THEN ${emailOwedSql(attendeeRef, listingRef)} ELSE 0 END) as email_owed`;

/** The stored flag value one attendee's email badge shows, or null when no
 * badge shows. The badge needs the flag up and a booked listing that still
 * collects an email. The read that produced the row resolved that rule into
 * `email_owed`. A read that did not apply the rule leaves the fields
 * absent, and absence never shows a badge. */
export const emailBadgePendingOrNull = (
  attendee: Pick<Attendee, "email_owed" | "email_pending">,
): number | null => {
  const pending = attendee.email_pending ?? PENDING_NOTIFICATION.none;
  return pending > 0 && attendee.email_owed === 1 ? pending : null;
};

/** SQL for "a booking still points at the attendee". `deleteListing` removes
 *  the bookings but keeps the attendee. The attendee browser reads its rows
 *  through this join. The count asks for it too, so it never counts an
 *  attendee the list cannot show. */
const bookedLineSql = (attendeeRef: string): SqlStatement => sql`EXISTS (
  SELECT 1 FROM listing_attendees AS booked_line
  JOIN listings AS booked_listing ON booked_listing.id = booked_line.listing_id
  WHERE booked_line.attendee_id = ${sqlName(`${attendeeRef}.id`)}
)`;

/** The count statement, separate from the count so the plan test can pin the
 * index the planner picks. */
// The plain OR term repeats the partial index's own predicate. Without it
// the planner cannot prove the count's WHERE implies the index's WHERE,
// and it falls back to the kind index over every attendee row. With it the
// plan seeks idx_attendees_pending_flags, and the second conjunct keeps
// the email and booking rules. EXPLAIN QUERY PLAN pins this.
export const pendingFlagsCountStatement = (): SqlStatement =>
  sql`SELECT COUNT(*) AS n FROM attendees
     WHERE kind = ${sqlLiteral(ATTENDEE_KIND)}
       AND (email_pending > 0 OR webhooks_pending > 0)
       AND ((email_pending > 0 AND ${emailOwedSql("attendees")})
            OR (webhooks_pending > 0 AND ${bookedLineSql("attendees")}))`;

/** How many attendees still owe a notification send. The dashboard shows this
 * count when it is above zero. Only customer attendee rows count, the rows
 * the attendee list and the badges can show. An email flag counts only while
 * a booked listing still collects an email, the same rule the badge applies.
 * A webhook flag counts only while a booking still points at the attendee. */
export const countAttendeesWithPendingFlags = async (): Promise<number> => {
  const row = await queryOne<{ n: number }>(pendingFlagsCountStatement());
  // A COUNT always yields one row. A missing row means the query broke.
  return Number(
    requireValue(row, "The pending-notification count returned no row").n,
  );
};
