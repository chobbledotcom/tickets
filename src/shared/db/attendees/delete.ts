/**
 * Deletion for attendees.
 */

import { queryAll, withTransaction } from "#db/client.ts";
import {
  clearExternalLinksForIdsStatement,
  repointExternalLinksStatement,
} from "#db/external-sources/target.ts";
import { ticketCountSumExpr } from "#db/migrations/schema/listing-aggregates.ts";
import { noteDeleteStatement } from "#db/notes/queries.ts";
import { assertRowsFreeToMove } from "#db/payment-admit-move.ts";
import { inStatement, plus } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlName } from "#db/sql.ts";
import { deleteFrom, update } from "#db/write.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  ATTENDEE_DATA_RULES,
  type AttendeeDataRule,
} from "./dependent-data.ts";

type DeleteAttendeeOptions = { releaseBookings?: boolean };
type ListingContribution = {
  booked_quantity: number;
  listing_id: number;
  tickets_count: number;
};

/**
 * Per-listing aggregate contributions of an attendee's lines, summed so the
 * hold-delete restore can add them back after deleting. `tickets_count` counts
 * only quantity > 0 rows (mirroring the delete trigger, which now subtracts 0
 * for a no-quantity line — see {@link ticketCountSumExpr}). `booked_quantity`
 * sums over all rows. Exported for the shared-predicate guard test.
 */
export const attendeeListingContributionsSql = (
  attendeeId: number,
): SqlStatement => sql`SELECT listing_id,
            COALESCE(SUM(quantity), 0) AS booked_quantity,
            ${ticketCountSumExpr()} AS tickets_count
       FROM listing_attendees
      WHERE attendee_id = ${attendeeId}
      GROUP BY listing_id`;

const attendeeListingContributions = (
  attendeeId: number,
): Promise<ListingContribution[]> =>
  queryAll<ListingContribution>(attendeeListingContributionsSql(attendeeId));

const restoreListingContributions = (
  contributions: ListingContribution[],
): SqlStatement[] =>
  contributions.map((row) =>
    update(tables.listings, (listing) => ({
      bookedQuantity: plus(listing.bookedQuantity, row.booked_quantity),
      ticketsCount: plus(listing.ticketsCount, row.tickets_count),
    })).where({ id: row.listing_id }),
  );

const dependentDeleteStatement = (
  rule: Extract<AttendeeDataRule, { action: "delete" }>,
  attendeeIds: SqlStatement,
): SqlStatement => {
  if (rule.kind === "notes") {
    return noteDeleteStatement("attendee", attendeeIds);
  }
  if (rule.kind === "through") {
    return sql`DELETE FROM ${sqlName(rule.table)}
         WHERE ${sqlName(rule.tableField)} IN (
           SELECT ${sqlName(`joined.${rule.joinedField}`)}
             FROM ${sqlName(rule.joinedTable)} AS joined
            WHERE ${sqlName(`joined.${rule.attendeeField}`)} IN (${attendeeIds})
         )`;
  }
  return sql`DELETE FROM ${sqlName(rule.table)} WHERE ${sqlName(rule.field)} IN (${attendeeIds})`;
};

type DeleteRule = Extract<AttendeeDataRule, { action: "delete" }>;
type RepointRule = Extract<AttendeeDataRule, { action: "repoint" }>;

const deleteRules = (): DeleteRule[] =>
  ATTENDEE_DATA_RULES.filter(
    (rule): rule is DeleteRule => rule.action === "delete",
  );

/** What one repoint rule leaves behind when the attendee is deleted: a cleared
 *  assignment for a single-column rule, and no row for a record-target rule. */
const repointRuleStatement = (
  rule: RepointRule,
  attendeeIds: SqlStatement,
): SqlStatement =>
  rule.kind === "external-links"
    ? clearExternalLinksForIdsStatement(rule.target, attendeeIds)
    : sql`UPDATE ${sqlName(rule.table)} SET ${sqlName(rule.field)} = NULL WHERE ${sqlName(rule.field)} IN (${attendeeIds})`;

/** Remove or detach every dependent row for one or many attendee ids. */
export const attendeeRemovalStatements = (
  attendeeIds: SqlStatement,
): SqlStatement[] =>
  ATTENDEE_DATA_RULES.flatMap((rule) => {
    if (rule.action === "delete") {
      return [dependentDeleteStatement(rule, attendeeIds)];
    }
    return rule.action === "repoint"
      ? [repointRuleStatement(rule, attendeeIds)]
      : [];
  });

/** Remove the attendees with these ids, after every dependent row. */
export const attendeesRemoval = (attendeeIds: SqlStatement): SqlStatement[] => [
  ...attendeeRemovalStatements(attendeeIds),
  deleteFrom(tables.attendees).where((attendee) =>
    inStatement(attendee.id, attendeeIds),
  ),
];

/** Clear the one booking-stage relationship a merge must replace early. */
export const checkoutStageDeleteStatements = (
  attendeeIds: SqlStatement,
): SqlStatement[] =>
  deleteRules()
    .filter((rule) => rule.table === "checkout_stages")
    .map((rule) => dependentDeleteStatement(rule, attendeeIds));

/** Move live attendee assignments while keeping their records. */
export const repointAttendeeDependents = (
  sourceId: number,
  targetId: number,
): SqlStatement[] =>
  ATTENDEE_DATA_RULES.flatMap((rule) =>
    rule.action === "repoint"
      ? [
          rule.kind === "external-links"
            ? repointExternalLinksStatement(rule.target, sourceId, targetId)
            : sql`UPDATE ${sqlName(rule.table)} SET ${sqlName(rule.field)} = ${targetId} WHERE ${sqlName(rule.field)} = ${sourceId}`,
        ]
      : [],
  );

/**
 * Delete an attendee and all dependent data tied to the attendee record.
 *
 * The payment rows this destroys are read for live work first, inside the same
 * transaction that removes them. A refund the operator has not finished — or
 * a payment the owner still has to look at — stops the delete instead of
 * disappearing with it. One batch inside the transaction keeps the write lock
 * held for a single round trip however many dependent tables there are.
 */
const purgeAttendee = (
  attendeeId: number,
  contributions: ListingContribution[],
): Promise<boolean> =>
  withTransaction(async (tx) => {
    await assertRowsFreeToMove(tx, [attendeeId], "delete");
    const results = await tx.batch([
      ...attendeeRemovalStatements(sql`${attendeeId}`),
      ...restoreListingContributions(contributions),
      deleteFrom(tables.attendees).where({ id: attendeeId }),
    ]);
    const deletion = requireValue(
      results.at(-1),
      "Missing attendee delete result",
    );
    return deletion.rowsAffected > 0;
  });

/**
 * Delete an attendee and all its listing links, payments, and answers.
 * Return false if another request already deleted the attendee.
 *
 * Refuses with {@link PaymentRowsBusyError} while one of the attendee's
 * payments is mid-refund or waiting on the owner.
 */
export const deleteAttendee = async (
  attendeeId: number,
  { releaseBookings = true }: DeleteAttendeeOptions = {},
): Promise<boolean> => {
  const contributions = releaseBookings
    ? []
    : await attendeeListingContributions(attendeeId);
  return purgeAttendee(attendeeId, contributions);
};
