/**
 * Run-sheet access: which booking legs an agent owns on a given day. Also
 * holds the row-identity filter that agent check-in uses to show only those
 * rows.
 *
 * Kept apart from `db.ts`, which reads and writes assignments — see
 * "Modularised" in docs/designing-systems.md.
 */

import type { TicketPair } from "#booking/ticket-moves.ts";
import { attendeeListingRows } from "#db/attendees/booking-rows.ts";
import { bookingSlotKey } from "#db/attendees/booking-slot.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { queryAll } from "#db/client.ts";
import {
  knownPart,
  primaryPageRows,
  projectPageRows,
  readPage,
} from "#db/fill-together.ts";
import { executeChangedRow } from "#db/guarded-writes.ts";
import { type DeliveryLegKind, legDateSql } from "#db/logistics-leg-date.ts";
import { columnFrom } from "#db/query.ts";
import {
  among,
  equal,
  greaterThan,
  hasIdsToRead,
  type IdFilter,
  idFilterSql,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlCommas,
  sqlList,
  sqlName,
  typedSql,
} from "#db/sql.ts";
import { userAgents } from "#db/user-agents.ts";
import { update } from "#db/write.ts";
import { compact, flatMap, uniqueBy } from "#fp";
import { mapGroupedRows } from "#shared/fp/records.ts";
import {
  type AssignmentRow,
  bookingAssignmentKey,
  mapBookingRows,
} from "./db.ts";

/** One leg of a booking on an agent's run sheet: a drop-off (`start`) or a
 * collection (`end`) for a single logistics agent on a single calendar date. */
export type AgentRunLeg = {
  kind: DeliveryLegKind;
  attendeeId: number;
  listingId: number;
  /** Exact `listing_attendees.id` rows backing this leg on this date. */
  listingAttendeeIds: readonly number[];
  agentId: number;
  /** Calendar date of this leg (YYYY-MM-DD): the drop-off date for a `start`
   * leg, and the last booked day (`end_at - 1 day`) for an `end` leg. */
  date: string;
  /** True when this leg belongs to a customer order rather than servicing. */
  isCustomer: boolean;
  /** Logistics time label ("" when unset). */
  time: string;
  done: boolean;
};

type RunSheetRow = AssignmentRow & {
  attendee_kind: string | null;
  id: number;
  start_done: number;
  end_done: number;
  start_date: string | null;
  end_date: string | null;
};

/** Build the run-sheet leg of one `kind` for a row, or null when that leg's
 * agent or date falls outside the requested sets. */
const buildLeg = (
  row: RunSheetRow,
  kind: DeliveryLegKind,
  agentSet: Set<number>,
  dateSet: Set<string>,
): AgentRunLeg | null => {
  const isStart = kind === "start";
  const agentId = isStart ? row.start_agent_id : row.end_agent_id;
  const date = isStart ? row.start_date : row.end_date;
  if (agentId === null || !agentSet.has(agentId)) return null;
  if (date === null || !dateSet.has(date)) return null;
  return {
    agentId,
    attendeeId: row.attendee_id,
    date,
    done: (isStart ? row.start_done : row.end_done) === 1,
    isCustomer: row.attendee_kind === ATTENDEE_KIND,
    kind,
    listingAttendeeIds: [row.id],
    listingId: row.listing_id,
    time: isStart ? row.start_time : row.end_time,
  };
};

/** The alias every run-sheet read walks `listing_attendees` rows under. */
const SOURCE = "listingAttendee";

/** Keeps the rows whose drop-off or collection leg one of the agents owns on
 *  one of the dates. Callers must return early on an empty list. */
const runSheetLegWhere = (
  agents: SqlStatement,
  dates: readonly string[],
): SqlStatement => {
  const column = columnFrom(SOURCE);
  const days = sqlList(dates);
  return sql`((${column("start_agent_id")} IN (${agents}) AND ${legDateSql(column("start_at"), "start")} IN (${days}))
        OR (${column("end_agent_id")} IN (${agents}) AND ${legDateSql(column("end_at"), "end")} IN (${days})))
        AND ${column("quantity")} > 0`;
};

/** Collapse the identical legs a multi-path booking yields (a listing booked
 *  * through a package beside its standalone or second-package row is several
 *  * `listing_attendees` rows) into ONE run-sheet entry: the agents, dates and
 *  * times are written per listing and {@link setLegDone} completes every path
 *  * row together, so the paths are one physical drop-off/collection. A
 *  * collapsed leg reads done only when EVERY path row is done — a path added
 *  * after the run was ticked resurfaces as outstanding. */
const collapseDuplicateLegs = (legs: AgentRunLeg[]): AgentRunLeg[] =>
  mapGroupedRows(
    legs,
    (leg) =>
      [
        leg.attendeeId,
        leg.listingId,
        leg.kind,
        leg.agentId,
        leg.date,
        leg.time,
      ].join("|"),
    (_key, first, group) => ({
      ...first,
      done: group.every((leg) => leg.done),
      listingAttendeeIds: group.flatMap((leg) => leg.listingAttendeeIds),
    }),
  );

/** The last day of a hire precedes its exclusive end date. */
const runSheetRows = (agents: SqlStatement, dates: readonly string[]) =>
  typedSql<RowsStatement<RunSheetRow>>(
    sql`SELECT ${sqlName(SOURCE)}.id, ${sqlName(SOURCE)}.attendee_id,
            ${sqlName(SOURCE)}.listing_id, ${sqlName(SOURCE)}.start_agent_id,
            ${sqlName(SOURCE)}.end_agent_id, ${sqlName(SOURCE)}.start_time,
            ${sqlName(SOURCE)}.end_time, ${sqlName(SOURCE)}.start_done,
            ${sqlName(SOURCE)}.end_done,
            attendees.kind AS attendee_kind,
            ${legDateSql(sqlName(`${SOURCE}.start_at`), "start")} AS start_date,
            ${legDateSql(sqlName(`${SOURCE}.end_at`), "end")} AS end_date
     FROM listing_attendees AS ${sqlName(SOURCE)}
     LEFT JOIN attendees ON attendees.id = ${sqlName(SOURCE)}.attendee_id
      WHERE ${runSheetLegWhere(agents, dates)}`,
  );

/** Subquery of logistics agent ids assigned to a user. */
export const userAgentIdsQuery = (userId: number) =>
  from(tables.user_logistics_agents)
    .where({ userId })
    .values((assignment) => assignment.agentId);

/** The SQL checks either leg. Check each leg against the same assignments
 * before any customer lookup, as a different driver can own the other leg. */
export const readUserRunSheet = async (
  userId: number,
  days: readonly [string, ...string[]],
  showPicker: boolean,
) => {
  const agents = userAgentIdsQuery(userId);
  const { agentIds, dates, rows } = await readPage({
    agentIds: userAgents.idsPart(userId),
    dates: showPicker ? agentRunSheetDatesPart(agents) : knownPart(null),
    // A driver can lose access between visits.
    rows: primaryPageRows(runSheetRows(agents, days)),
  });
  const agentSet = new Set(agentIds);
  const dateSet = new Set(days);
  const legs = flatMap((row: RunSheetRow) =>
    compact([
      buildLeg(row, "start", agentSet, dateSet),
      buildLeg(row, "end", agentSet, dateSet),
    ]),
  )(rows);
  return {
    dates,
    legs: collapseDuplicateLegs(legs),
    noAgents: agentSet.size === 0,
  };
};

const bookingRefKey = (booking: TicketPair): string =>
  bookingAssignmentKey(booking.attendeeId, booking.listingId);

/** A booking row matched on an agent's run sheet, with its full slot identity
 * (attendee + listing + date + parent + package) populated from the database
 * row. Two `listing_attendees` rows can share `(attendee_id, listing_id)` when
 * one attendee books the same listing on different dates or package paths. A
 * matched-row reply therefore carries all slot dimensions instead of just the
 * attendee/listing pair. Callers test an entry's row identity against this
 * with {@link runSheetBookingKey}. */
export type RunSheetBooking = {
  attendeeId: number;
  listingId: number;
  /** `DATE(start_at)` of the matched row (YYYY-MM-DD). Null only when the
   * matched row has no `start_at` (a dateless, non-daily booking) — possible
   * only via the collection leg, since the drop-off leg needs a `start_at`
   * date. */
  date: string | null;
  parentListingId: number;
  packageGroupId: number;
};

/** Stable row-identity key for one booking row: `attendeeId` plus the booking
 * slot key. The unique index on (listing_id, attendee_id, start_at,
 * parent_listing_id, package_group_id) guarantees uniqueness across rows. Both
 * sides of the agent-check-in filter use it so a matched row never blesses
 * another row with the same (attendee, listing) pair. */
export const runSheetBookingKey = (
  booking: Readonly<
    Pick<
      RunSheetBooking,
      "attendeeId" | "listingId" | "date" | "parentListingId" | "packageGroupId"
    >
  >,
): string =>
  `${booking.attendeeId}|${bookingSlotKey(
    booking.listingId,
    booking.date,
    booking.parentListingId,
    booking.packageGroupId,
  )}`;

/** The matched booking rows the agent can view. Each row's full slot identity
 * comes from `listing_attendees` rows with a leg owned by one of `agentIds` on
 * one of `dates`. Callers filter richer rows (for example token entries) by
 * testing each row's {@link runSheetBookingKey} against this set. A multi-row
 * attendee then exposes only rows whose legs the agent owns. */
export const getAgentRunSheetBookings = async (
  agentIds: IdFilter,
  dates: string[],
  bookings: TicketPair[],
): Promise<RunSheetBooking[]> => {
  if (!hasIdsToRead(agentIds)) return [];
  if (dates.length === 0) return [];
  if (bookings.length === 0) return [];

  const uniqueBookings = uniqueBy(bookingRefKey)(bookings);
  const source = columnFrom(SOURCE);
  const bookingPairs = sqlCommas(
    uniqueBookings.map(
      (booking) => sql`(${booking.attendeeId}, ${booking.listingId})`,
    ),
  );
  const rows = await queryAll<{
    attendee_id: number;
    date: string | null;
    listing_id: number;
    parent_listing_id: number;
    package_group_id: number;
  }>(
    sql`WITH requested_booking(attendee_id, listing_id) AS (
       VALUES ${bookingPairs}
     )
     SELECT DISTINCT ${source("attendee_id")},
                      ${source("listing_id")},
                      ${legDateSql(source("start_at"), "start")} AS date,
                      ${source("parent_listing_id")},
                      ${source("package_group_id")}
     FROM listing_attendees AS ${sqlName(SOURCE)}
     JOIN requested_booking AS requestedBooking
       ON requestedBooking.attendee_id = ${source("attendee_id")}
      AND requestedBooking.listing_id = ${source("listing_id")}
     WHERE ${runSheetLegWhere(idFilterSql(agentIds), dates)}`,
  );
  return mapBookingRows(rows, (row) => ({
    date: row.date,
    packageGroupId: row.package_group_id,
    parentListingId: row.parent_listing_id,
  }));
};

/**
 * The distinct calendar dates on which the given logistics agents have a
 * run-sheet leg: drop-off dates (`start_at`) and collection dates
 * (`end_at - 1 day`, see {@link readUserRunSheet}). Only staff use the picker.
 */
const agentRunSheetDatesPart = (agents: SqlStatement) => {
  const statement = typedSql<RowsStatement<{ date: string }>>(
    // quantity > 0 mirrors the run-sheet query: a no-quantity sentinel line is
    // never an operational delivery, so it must not offer a date to open.
    sql`SELECT ${legDateSql(sqlName("start_at"), "start")} AS date FROM listing_attendees
        WHERE start_agent_id IN (${agents})
          AND start_at IS NOT NULL AND quantity > 0
      UNION
      SELECT ${legDateSql(sqlName("end_at"), "end")} AS date FROM listing_attendees
        WHERE end_agent_id IN (${agents})
          AND end_at IS NOT NULL AND quantity > 0`,
  );
  return projectPageRows(statement, (rows) =>
    rows.map((row) => row.date).toSorted((a, b) => a.localeCompare(b)),
  );
};

/**
 * Mark a booking leg done or undone only when its logistics agent is in
 * `agentIds`. This enforces that an agent user updates only their own runs.
 * Only the row whose leg falls on `date` updates, scoping marks to the shown
 * day. Returns true when a row was updated (the agent owns the leg on that
 * date).
 */
export const setLegDone = async (
  attendeeId: number,
  listingId: number,
  kind: DeliveryLegKind,
  date: string,
  done: boolean,
  agentIds: number[],
): Promise<boolean> => {
  if (agentIds.length === 0) return false;
  const isStart = kind === "start";
  const mark = done ? 1 : 0;
  return executeChangedRow(
    // The date predicate scopes the update to the leg on the claimed run-sheet
    // day. A listing+attendee can span dates, so without it a mark flips legs
    // on other days. Requiring quantity > 0 refuses no-quantity lines, so a
    // stale or crafted form cannot mark a hidden ghost's delivery done.
    update(
      tables.listing_attendees,
      isStart ? { startDone: mark } : { endDone: mark },
    ).where((row) => [
      ...attendeeListingRows(attendeeId, listingId)(row),
      equal(
        valued<string | null>(
          legDateSql(isStart ? row.startAt : row.endAt, kind),
        ),
        date,
      ),
      among(isStart ? row.startAgentId : row.endAgentId, agentIds),
      greaterThan(row.quantity, 0),
    ]),
  );
};
