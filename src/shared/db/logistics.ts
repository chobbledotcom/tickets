/**
 * Agents are stored per booking line. The per-attendee
 * `split_logistics_agents` flag records whether the operator entered one pair
 * for the whole order or a distinct pair per delivered listing.
 *
 * Run-sheet reads live next door in `logistics-run-sheet.ts`.
 */

import { dateToRange, overlapping } from "#db/capacity.ts";
import { executeBatch } from "#db/client.ts";
import { pageRows, projectPageRows, readPart } from "#db/fill-together.ts";
import {
  among,
  and,
  equal,
  greaterThan,
  hasIdsToRead,
  idAmong,
  literal,
  or,
  type SelectedIds,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { update } from "#db/write.ts";

/** A start/end agent pair (null = unassigned) plus optional start/end times
 * ("" when unset). Times are logistics-only metadata — never used for
 * availability or capacity. */
export type LogisticsAssignment = {
  startAgentId: number | null;
  endAgentId: number | null;
  startTime: string;
  endTime: string;
};

/** A booking's logistics assignment, keyed by listing. */
export type BookingLogisticsAssignment = LogisticsAssignment & {
  attendeeId: number;
  listingId: number;
};

/** The raw `listing_attendees` logistics columns: who/what plus each leg's
 * agent and time. Also the base of the overlap query's rows (overlap.ts). */
export type AssignmentRow = {
  attendee_id: number;
  listing_id: number;
  start_agent_id: number | null;
  end_agent_id: number | null;
  start_time: string;
  end_time: string;
};

/** Map query rows that each carry an `attendee_id`/`listing_id` pair into a
 * result that always begins with those two camelCase fields plus caller-
 * supplied extras. Shared with `logistics-run-sheet.ts` so the booking-ref
 * prefix cannot drift between the assignment read and the run-sheet read. */
export const mapBookingRows = <
  Row extends { attendee_id: number; listing_id: number },
  Extra extends Record<string, unknown>,
>(
  rows: readonly Row[],
  extend: (row: Row) => Extra,
): (Extra & { attendeeId: number; listingId: number })[] =>
  rows.map((row) => ({
    attendeeId: row.attendee_id,
    listingId: row.listing_id,
    ...extend(row),
  }));

/** Build the stable key used to look up a booking's assignment. */
/* jscpd:ignore-start -- one-line two-id key template coincidence */
export const bookingAssignmentKey = (
  attendeeId: number,
  listingId: number,
): string => `${attendeeId}|${listingId}`;
/* jscpd:ignore-end */

/** Keep only rows whose booking matches a logistics assignment predicate. */
export const filterByMatchingAssignments = <
  A extends { attendeeId: number; listingId: number },
  R extends { id: number },
>(
  attendees: readonly R[],
  listingIdOf: (row: R) => number,
  assignments: readonly A[],
  matches: (assignment: A) => boolean,
): R[] => {
  const keys = new Set(
    assignments
      .filter(matches)
      .map((a) => bookingAssignmentKey(a.attendeeId, a.listingId)),
  );
  return attendees.filter((row) =>
    keys.has(bookingAssignmentKey(row.id, listingIdOf(row))),
  );
};

/**
 * Persist an attendee's logistics assignments: the split flag plus, for each
 * listed listing, the drop-off/collection agents on its booking row(s). A
 * listing absent from the map is left untouched. Runs as a single batch.
 */
export const setLogisticsAssignments = async (
  attendeeId: number,
  split: boolean,
  perListing: Map<number, LogisticsAssignment>,
): Promise<void> => {
  const statements = [
    update(tables.attendees, { splitLogisticsAgents: split ? 1 : 0 }).where({
      id: attendeeId,
    }),
    ...Array.from(perListing.entries()).map(([listingId, assignment]) =>
      update(tables.listing_attendees, {
        endAgentId: assignment.endAgentId,
        endTime: assignment.endTime,
        startAgentId: assignment.startAgentId,
        startTime: assignment.startTime,
      }).where({ attendeeId, listingId }),
    ),
  ];
  await executeBatch(statements);
};

/** Read an attendee's per-listing logistics assignments (for the edit form). */
export const logisticsAssignmentsPart = (attendeeId: number) =>
  projectPageRows(
    from(tables.listing_attendees)
      .where({ attendeeId })
      .pick("listingId", "startAgentId", "endAgentId", "startTime", "endTime"),
    (rows) =>
      new Map(
        rows.map(({ listingId, ...assignment }) => [listingId, assignment]),
      ),
  );

const assignmentsPart = (ids: SelectedIds) => {
  const lines = from(tables.listing_attendees).where((line) =>
    idAmong(line.attendeeId, ids),
  );
  return pageRows(
    hasIdsToRead(ids)
      ? lines.pick(
          "attendeeId",
          "listingId",
          "startAgentId",
          "endAgentId",
          "startTime",
          "endTime",
        )
      : null,
  );
};

export const getLogisticsAssignmentsForAttendees = (
  attendeeIds: number[],
): Promise<BookingLogisticsAssignment[]> =>
  readPart(assignmentsPart(attendeeIds));

/** The date selects people, not legs. An assignment belongs to the whole
 * customer and listing pair, even across several dates or package paths. */
export const calendarAssignmentsPart = (date: string, fixedIds: number[]) => {
  const { startAt, endAt } = dateToRange(date);
  const onDay = overlapping({ end: endAt, start: startAt });
  const bookings = from(tables.listing_attendees, { listing: {} })
    .as("booking")
    .where((line) => [
      greaterThan(line.quantity, literal(0)),
      or(
        among(line.listingId, fixedIds),
        and(equal(line.listing.listingType, literal("daily")), ...onDay(line)),
      ),
    ]);
  return assignmentsPart(bookings.values((line) => line.attendeeId));
};

/** Clear every booking reference to an agent (used before deleting it). */
export const clearLogisticsAgentReferences = async (
  agentId: number,
): Promise<void> => {
  await executeBatch([
    update(tables.listing_attendees, { startAgentId: null }).where({
      startAgentId: agentId,
    }),
    update(tables.listing_attendees, { endAgentId: null }).where({
      endAgentId: agentId,
    }),
  ]);
};
