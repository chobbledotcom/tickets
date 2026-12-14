/**
 * Capacity is enforced twice: read-only preflight plus per-write CAPACITY_GUARD
 * in the atomic batch. "Remove every line" is rejected up front.
 */

import type {
  AttendeePii,
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import {
  bookingRowAbortGuard,
  bookingRowDelete,
  inBookingSlot,
} from "#db/attendees/booking-rows.ts";
import { hasDuplicateBookingSlot } from "#db/attendees/booking-slot.ts";
import {
  buildCapacityCheckedInsert,
  unfitListingIds,
} from "#db/attendees/capacity/checks.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { attendeePiiWriteStatements } from "#db/attendees/pii-write.ts";
import { LISTING_ATTENDEE_ROW_COLS } from "#db/attendees/queries.ts";
import { capacityConditionFor } from "#db/capacity.ts";
import { executeBatchWithResults, queryAll } from "#db/client.ts";
import { abortUnless } from "#db/guarded-writes.ts";
import { among, or, valued } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import {
  activeAllocationGuardForBooking,
  allocatedListingIdsForBookings,
  clearTerminalAllocationsForBookingRow,
  HOLDS_ACTIVE_ALLOCATIONS,
  listingIdsForBookingsWhere,
  stockGuardedBookingsForEdit,
} from "#db/stock/allocation-guards.ts";
import { type Changes, update } from "#db/write.ts";
import { partition, requiredMapValue, unique } from "#fp";
import {
  CANCELLABLE_STATUSES,
  isCancellable,
} from "#payment/subscription-machine-spec.ts";
import type { AttendeeUpdateFailureReason } from "#shared/attendee-failures.ts";

/** Aborts the whole write batch when the preceding capacity-checked write
 * affected zero rows by violating NOT NULL on listing_attendees. */
export const CAPACITY_GUARD: SqlStatement = abortUnless(
  sql`listing_attendees (listing_id, attendee_id, quantity)`,
  sql`NULL, NULL, 1`,
)(sql`changes() != 0`);

/** Clears logistics agents, times, and done flags on quantity-0 sentinel lines. */
const noQuantityResetColumns = (
  quantity: number,
): Changes<"listing_attendees"> =>
  quantity === 0
    ? {
        endAgentId: null,
        endDone: 0,
        endTime: "",
        startAgentId: null,
        startDone: 0,
        startTime: "",
      }
    : {};

/** The booking shape `checkLineCapacity` and `buildCapacityCheckedInsert`
 * expect, projected from a desired line. */
const lineBooking = (line: DesiredListingLine) => ({
  date: line.date,
  durationDays: line.durationDays,
  listingId: line.listingId,
  packageGroupId: line.packageGroupId ?? 0,
  quantity: line.quantity,
});
const lineRange = (line: DesiredListingLine) =>
  dateToStartEnd(line.date, line.durationDays);

/** Result of an atomic attendee update. Failures carry `listingIds`, naming
 *  the SPECIFIC listings that failed the capacity preflight. That lets callers
 *  report what actually sold out instead of a bare reason string. Empty when
 *  no specific listing is to blame, such as a duplicate booking slot (see
 *  {@link applyAttendeeAtomicEdit}) or a `no_lines` rejection. */
export type UpdateAttendeeAtomicResult =
  | { success: true }
  | {
      success: false;
      reason: AttendeeUpdateFailureReason;
      listingIds: number[];
    };

/** A pre-fetched existing booking row plus its line key. */
export type ExistingLine = {
  key: string;
  booking: ListingAttendeeRow;
};

/** The distinct listing ids an attendee's existing lines book, in line order. */
export const existingListingIds = (
  existing: readonly ExistingLine[],
): number[] => unique(existing.map((line) => line.booking.listing_id));

export type AttendeeEditWork = {
  before: SqlStatement[];
  after: SqlStatement[];
};
/** Read all current listing_attendees rows for an attendee, with line keys. */
export const loadExistingLines = async (
  attendeeId: number,
): Promise<ExistingLine[]> => {
  const rows = await queryAll<ListingAttendeeRow>(
    sql`SELECT ${LISTING_ATTENDEE_ROW_COLS}
     FROM listing_attendees WHERE attendee_id = ${attendeeId}
     ORDER BY start_at, listing_id`,
  );
  return rows.map((booking) => ({
    booking,
    key: lineKeyFromBooking(booking),
  }));
};

/** Build the canonical line key from a stored booking row. Matches the form's
 * hidden `${listingId}|${startAt}|${parentListingId}|${packageGroupId}` field.
 * The `parent_listing_id` part separates rows when one child is booked under
 * two parents. The `package_group_id` part separates rows when one listing is
 * booked through two packages, or a package plus a standalone row. */
export const lineKeyFromBooking = (booking: ListingAttendeeRow): string =>
  `${booking.listing_id}|${
    booking.start_at ?? ""
  }|${booking.parent_listing_id}|${booking.package_group_id}`;

/**
 * Read-only preflight: the listing ids among `desired` that do NOT fit. Uses
 * the same self-excluding capacity expression as the write guards. Each line
 * targets a distinct listing/date slot and excludes the attendee's own rows.
 * An empty result means the whole edit fits. The per-line `CAPACITY_GUARD` in
 * the write batch closes the narrow window between preflight and commit.
 */
const unfitLineListingIds = (
  attendeeId: number,
  desired: DesiredListingLine[],
): Promise<number[]> => unfitListingIds(desired.map(lineBooking), attendeeId);

/** The preflight capacity rejection, or null when every *changed* line fits
 *  (unchanged no-op preserves are excluded — see {@link isUnchangedLine}) or
 *  overbooking skips the preflight entirely. Split out of {@link
 *  applyAttendeeAtomicEdit} to keep that function's branching flat. */
const preflightCapacityFailure = async (
  attendeeId: number,
  desired: DesiredListingLine[],
  existingByKey: Map<string, ListingAttendeeRow>,
  allowOverbook: boolean,
): Promise<{
  success: false;
  reason: "capacity_exceeded";
  listingIds: number[];
} | null> => {
  if (allowOverbook) return null;
  const changed = changedLinesForPreflight(desired, existingByKey);
  if (changed.length === 0) return null;
  const listingIds = await unfitLineListingIds(attendeeId, changed);
  return listingIds.length > 0
    ? { listingIds, reason: "capacity_exceeded", success: false }
    : null;
};

/** True when a desired line preserves an existing booking unchanged (same slot,
 *  date range, and quantity). Unchanged lines add no capacity, so `active = 1`
 *  guards must not strand them on deactivated listings. A line with the same
 *  key that moves its date or changes quantity IS changed and must be
 *  capacity-checked. */
export const isUnchangedLine = (
  line: DesiredListingLine,
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
): boolean => {
  const existing = existingByKey.get(line.key);
  if (!existing || existing.quantity !== line.quantity) return false;
  const { startAt, endAt } = lineRange(line);
  return existing.start_at === startAt && existing.end_at === endAt;
};

/** The lines whose capacity impact must be preflight-checked: new or
 *  quantity-changed lines, excluding unchanged preserves. */
const changedLinesForPreflight = (
  desired: DesiredListingLine[],
  existingByKey: Map<string, ListingAttendeeRow>,
): DesiredListingLine[] =>
  desired.filter((line) => !isUnchangedLine(line, existingByKey));

/** The existing row's start_at, parent_listing_id, and package_group_id for
 *  the UPDATE pin. Ensures an attendee with two rows for the same daily
 *  listing (different dates, parents, or packages) updates only the target. */
const oldPinOf = (
  line: DesiredListingLine,
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
): {
  startAt: string | null;
  parentListingId: number;
  packageGroupId: number;
} => {
  const row = requiredMapValue(existingByKey, line.key);
  return {
    packageGroupId: row.package_group_id,
    parentListingId: row.parent_listing_id,
    startAt: row.start_at,
  };
};

/** The UPDATE statement for one existing line. Unconditional (no capacity
 *  guard) when the caller opted into overbooking OR the line is an unchanged
 *  no-op preserve. Capacity-checked and guarded otherwise. */
export const updateStatementFor = (
  line: DesiredListingLine,
  attendeeId: number,
  oldPin: {
    startAt: string | null;
    parentListingId: number;
    packageGroupId: number;
  },
  skipCapacityGuard: boolean,
): SqlStatement => {
  const { startAt, endAt } = lineRange(line);
  // A smaller quantity also lowers the admitted count, so it never exceeds it.
  const changes = update(tables.listing_attendees, (row) => ({
    checkedIn: valued<number>(sql`MIN(${row.checkedIn}, ${line.quantity})`),
    endAt,
    quantity: line.quantity,
    startAt,
    ...noQuantityResetColumns(line.quantity),
  }));
  const slot = inBookingSlot(attendeeId, {
    listing_id: line.listingId,
    package_group_id: oldPin.packageGroupId,
    parent_listing_id: oldPin.parentListingId,
    start_at: oldPin.startAt,
  });
  return changes.where((row) => [
    ...slot(row),
    skipCapacityGuard ? true : capacityConditionFor(line, attendeeId),
  ]);
};

/** One desired line's write statement, and whether the batch must follow it
 * with CAPACITY_GUARD: a capacity-checked write can affect zero rows, an
 * unconditional one cannot. */
export const lineStatementFor = (
  line: DesiredListingLine,
  attendeeId: number,
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
  allowOverbook: boolean,
): { guarded: boolean; statement: SqlStatement } => {
  if (!line.exists) {
    return {
      guarded: !allowOverbook,
      statement: buildCapacityCheckedInsert(
        lineBooking(line),
        attendeeId,
        allowOverbook,
      ),
    };
  }
  const skipGuard = allowOverbook || isUnchangedLine(line, existingByKey);
  return {
    guarded: !skipGuard,
    statement: updateStatementFor(
      line,
      attendeeId,
      oldPinOf(line, existingByKey),
      skipGuard,
    ),
  };
};

/** The stored rows the desired line set no longer names. */
const removedLines = (
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
): ListingAttendeeRow[] => {
  const desiredKeys = new Set(desired.map((line) => line.key));
  return [...existingByKey.values()].filter(
    (row) => !desiredKeys.has(lineKeyFromBooking(row)),
  );
};

/** What an edit does with the answers of a line that it removes. A removed
 * line takes its answers with it, so the default refuses the edit. */
export type RemovedLineAnswers = "refuse" | "delete";

/** The rule for a caller that did, or did not, ask to delete the answers. */
export const removedLineAnswersFor = (
  deleteAnswers: boolean,
): RemovedLineAnswers => (deleteAnswers ? "delete" : "refuse");

/** True for a booking row that holds answers. */
const HOLDS_ANSWERS = valued<boolean>(
  sql`EXISTS (SELECT 1 FROM attendee_answers AS answer
    WHERE answer.booking_row_id = listingAttendee.id)`,
);

/** A guard that aborts the batch while a removed booking row must stay.
 * Triggers when the row has a live subscription or protected answers. Its row
 * with no listing breaks NOT NULL. It tests the current row, not changes(), so
 * an absent ordinary row stays a no-op. */
const removedRowGuard = (
  attendeeId: number,
  booking: ListingAttendeeRow,
  answers: RemovedLineAnswers,
): SqlStatement =>
  bookingRowAbortGuard(attendeeId, booking, (row) =>
    or(
      among(row.subscriptionStatus, CANCELLABLE_STATUSES),
      HOLDS_ACTIVE_ALLOCATIONS,
      answers === "refuse" && HOLDS_ANSWERS,
    ),
  );

const existingAndNewLines = partition(
  (line: DesiredListingLine) => line.exists,
);

/** Each removed line has a guard before its delete. Capacity-checked writes
 * have CAPACITY_GUARD after them. */
export const buildAttendeeEditBatch = (
  attendeeId: number,
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
  { allowOverbook, removedLineAnswers }: EditRules,
): SqlStatement[] => {
  const removed = removedLines(desired, existingByKey);
  const changedStockGuards = stockGuardedBookingsForEdit(
    desired,
    existingByKey,
    [],
  ).map((booking) => activeAllocationGuardForBooking(attendeeId, booking));
  const statements: SqlStatement[] = [
    ...changedStockGuards,
    ...removed.flatMap((booking): SqlStatement[] => [
      removedRowGuard(attendeeId, booking, removedLineAnswers),
      clearTerminalAllocationsForBookingRow(attendeeId, booking),
      bookingRowDelete(attendeeId, booking),
    ]),
  ];
  for (const lines of existingAndNewLines(desired)) {
    for (const line of lines) {
      const { guarded, statement } = lineStatementFor(
        line,
        attendeeId,
        existingByKey,
        allowOverbook,
      );
      statements.push(statement);
      if (guarded) statements.push(CAPACITY_GUARD);
    }
  }
  return statements;
};

/** How an edit treats capacity and the answers of removed lines. */
type EditRules = {
  allowOverbook: boolean;
  removedLineAnswers: RemovedLineAnswers;
};

/** The choices of one edit. Each one has a safe default: no overbooking, a
 * refusal to delete answers, and no extra writes. */
export type AttendeeEditOptions = Partial<EditRules> & {
  work?: AttendeeEditWork;
};

/** The listings among these rows that hold answers. */
export const answeredListingIds = listingIdsForBookingsWhere(HOLDS_ANSWERS);

/**
 * Apply a desired final-state line set to an existing attendee atomically.
 *
 * - `attendeeId` — the attendee being edited.
 * - `pii` — all PII facts, encrypted inside the same transaction.
 * - `desired` — the desired final-state line set.
 */
export const applyAttendeeAtomicEdit = async (
  attendeeId: number,
  pii: AttendeePii,
  desired: DesiredListingLine[],
  {
    allowOverbook = false,
    removedLineAnswers = "refuse",
    work = { after: [], before: [] },
  }: AttendeeEditOptions = {},
): Promise<UpdateAttendeeAtomicResult> => {
  if (desired.length === 0) {
    return { listingIds: [], reason: "no_lines", success: false };
  }

  // Reject duplicate booking slots up front. Two desired lines on the same
  // slot will collide on the unique index. Not a capacity shortfall, so no
  // specific listing is named.
  if (hasDuplicateBookingSlot(desired)) {
    return { listingIds: [], reason: "capacity_exceeded", success: false };
  }

  const existing = await loadExistingLines(attendeeId);
  const existingByKey = new Map(existing.map((e) => [e.key, e.booking]));

  // A removed line loses its row, and a row with a running subscription must
  // stay until the owner cancels it.
  const removed = removedLines(desired, existingByKey);
  const lostPlans = removed.filter((booking) =>
    isCancellable(booking.subscription_status),
  );
  if (lostPlans.length > 0) {
    return {
      listingIds: lostPlans.map((booking) => booking.listing_id),
      reason: "subscription_live",
      success: false,
    };
  }
  const stockBlocked = await allocatedListingIdsForBookings(
    attendeeId,
    stockGuardedBookingsForEdit(desired, existingByKey, removed),
  );
  if (stockBlocked.length > 0) {
    return {
      listingIds: stockBlocked,
      reason: "stock_allocated",
      success: false,
    };
  }
  const answered =
    removedLineAnswers === "refuse"
      ? await answeredListingIds(attendeeId, removed)
      : [];
  if (answered.length > 0) {
    return { listingIds: answered, reason: "answers_held", success: false };
  }

  const preflightFailure = await preflightCapacityFailure(
    attendeeId,
    desired,
    existingByKey,
    allowOverbook,
  );
  if (preflightFailure) return preflightFailure;

  // Build one batch that runs as a single ACID transaction. Each
  // capacity-checked write is immediately followed by CAPACITY_GUARD, which
  // aborts (and rolls back) the whole batch if that write affected no rows.
  const statements: SqlStatement[] = [
    ...work.before,
    ...(await attendeePiiWriteStatements(attendeeId, pii)),
    ...buildAttendeeEditBatch(attendeeId, desired, existingByKey, {
      allowOverbook,
      removedLineAnswers,
    }),
    ...work.after,
  ];

  // A concurrent capacity change or live plan can refuse the batch after
  // preflight. Its guard throws a database error and rolls back every write.
  // A retry reads the current bookings and repeats the preflight.
  await executeBatchWithResults(statements);

  return { success: true };
};

/** Re-export so route handlers can build the input type without importing
 * the DB layer's internal module path. */
export type { AttendeePii };
