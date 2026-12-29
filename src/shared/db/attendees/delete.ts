/**
 * Deletion for attendees.
 */

import { resultRows, withTransaction } from "#db/client.ts";
import { ticketCountSumExpr } from "#db/migrations/schema/listing-aggregates.ts";
import { noteDeleteStatement } from "#db/notes/queries.ts";
import { assertRowsFreeToMove } from "#db/payment-admit-move.ts";
import { existsOn, records } from "#db/record-table.ts";
import { inStatement, plus } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlName } from "#db/sql.ts";
import { deleteFrom, update } from "#db/write.ts";
import {
  clearExternalLinksForIdsStatement,
  repointExternalLinksStatement,
} from "#features/external-sources/target.ts";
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
 * Only the request that finds the attendee under the write lock can delete it.
 * The counts must match what the triggers subtract for the deleted lines.
 * Live payment work stops the delete with {@link PaymentRowsBusyError}.
 */
export const deleteAttendee = (
  attendeeId: number,
  { releaseBookings = true }: DeleteAttendeeOptions = {},
): Promise<boolean> =>
  withTransaction(async (tx) => {
    if (!(await existsOn(tx, records.attendees.byId(attendeeId)))) return false;
    await assertRowsFreeToMove(tx, [attendeeId], "delete");
    const removal = attendeesRemoval(sql`${attendeeId}`);
    if (!releaseBookings) {
      const rows = await tx.execute(
        attendeeListingContributionsSql(attendeeId),
      );
      const counts = restoreListingContributions(
        resultRows<ListingContribution>(rows),
      );
      await tx.batch([...removal, ...counts]);
    } else {
      await tx.batch(removal);
    }
    return true;
  });
