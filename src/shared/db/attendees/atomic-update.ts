/** Preflight names the lines that fail. The batch checks them again at write time. */

import type {
  AttendeePii,
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import {
  bookingRowAbortGuard,
  inBookingSlot,
  inBookingSnapshot,
  matchingBookingListingIds,
} from "#db/attendees/booking-rows.ts";
import {
  bookingSlotKey,
  hasDuplicateBookingSlot,
  slotOfRow,
} from "#db/attendees/booking-slot.ts";
import {
  buildCapacityCheckedInsert,
  unfitListingIds,
} from "#db/attendees/capacity/checks.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { attendeePiiWriteStatements } from "#db/attendees/pii-write.ts";
import { LISTING_ATTENDEE_ROW_COLS } from "#db/attendees/queries.ts";
import { capacityConditionFor } from "#db/capacity.ts";
import {
  executeBatchWithResults,
  queryAllPrimary,
  queryBatchPrimary,
  resultRows,
} from "#db/client.ts";
import { abortUnless, isBookingWriteGuardFailure } from "#db/guarded-writes.ts";
import {
  among,
  type Condition,
  equal,
  or,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import {
  deleteBookingRowWithTerminalAllocations,
  holdsActiveAllocations,
} from "#db/stock/allocations/guards.ts";
import { type Changes, update } from "#db/write.ts";
import { mapNotNullish, partition, requiredMapValue, unique } from "#fp";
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

/** New lines can belong to a package but never to a parent. */
const lineBooking = (line: DesiredListingLine) => ({
  date: line.date,
  durationDays: line.durationDays,
  listingId: line.listingId,
  packageGroupId: line.packageGroupId ?? 0,
  quantity: line.quantity,
});

/** A failure names the listings at fault, if any. */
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
  const rows = await queryAllPrimary<ListingAttendeeRow>(
    sql`SELECT ${LISTING_ATTENDEE_ROW_COLS}
     FROM listing_attendees WHERE attendee_id = ${attendeeId}
     ORDER BY start_at, listing_id`,
  );
  return rows.map((booking) => ({
    booking,
    key: lineKeyFromBooking(booking),
  }));
};

/** The form keeps the original slot key even when the date changes. */
export const lineKeyFromBooking = (booking: ListingAttendeeRow): string =>
  bookingSlotKey(...slotOfRow(booking));

type PlannedLine = {
  line: DesiredListingLine;
  guarded: boolean;
  change: {
    booking: ListingAttendeeRow;
    moved: boolean;
    range: { startAt: string | null; endAt: string | null };
    stockGuard: ListingAttendeeRow | null;
    unchanged: boolean;
  } | null;
};

/** A positive quantity change needs capacity but can keep its stock. */
const bookingChange = (
  line: DesiredListingLine,
  booking: ListingAttendeeRow,
) => {
  const range = dateToStartEnd(line.date, line.durationDays);
  const moved =
    booking.start_at !== range.startAt || booking.end_at !== range.endAt;
  return {
    booking,
    moved,
    range,
    stockGuard: moved || line.quantity === 0 ? booking : null,
    unchanged: !moved && booking.quantity === line.quantity,
  };
};

export const isUnchangedLine = (
  line: DesiredListingLine,
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
): boolean => {
  const booking = existingByKey.get(line.key);
  return booking !== undefined && bookingChange(line, booking).unchanged;
};

const planLine = (
  line: DesiredListingLine,
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
  allowOverbook: boolean,
): PlannedLine => {
  const change = line.exists
    ? bookingChange(line, requiredMapValue(existingByKey, line.key))
    : null;
  // Unchanged lines can stay on inactive listings.
  return { change, guarded: !allowOverbook && !change?.unchanged, line };
};

type EditPlan = {
  lines: PlannedLine[];
  stock: ListingAttendeeRow[];
};

const stockChanges = mapNotNullish(
  (edit: PlannedLine) => edit.change?.stockGuard,
);

const planLines = (
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
  allowOverbook: boolean,
): EditPlan => {
  const lines = desired.map((line) =>
    planLine(line, existingByKey, allowOverbook),
  );
  return { lines, stock: stockChanges(lines) };
};

export const updateStatementFor = (
  line: DesiredListingLine,
  attendeeId: number,
  oldPin: {
    endAt: string | null;
    quantity: number;
    startAt: string | null;
    parentListingId: number;
    packageGroupId: number;
  },
  skipCapacityGuard: boolean,
  { startAt, endAt } = dateToStartEnd(line.date, line.durationDays),
  writeDates = true,
): SqlStatement => {
  // A smaller quantity also lowers the admitted count, so it never exceeds it.
  // Always pin the reviewed end date and quantity even when overbooking: an
  // overbooking choice bypasses capacity only, never stale state.
  const changes = update(tables.listing_attendees, (row) => ({
    checkedIn: valued<number>(sql`MIN(${row.checkedIn}, ${line.quantity})`),
    ...(writeDates ? { endAt, startAt } : {}),
    quantity: line.quantity,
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
    equal(row.endAt, oldPin.endAt),
    equal(row.quantity, oldPin.quantity),
    skipCapacityGuard ? true : capacityConditionFor(line, attendeeId),
  ]);
};

const writeLine = (
  attendeeId: number,
  { change, guarded, line }: PlannedLine,
): SqlStatement => {
  if (!change) {
    return buildCapacityCheckedInsert(lineBooking(line), attendeeId, !guarded);
  }
  const { booking, moved, range } = change;
  const pin = {
    endAt: booking.end_at,
    packageGroupId: booking.package_group_id,
    parentListingId: booking.parent_listing_id,
    quantity: booking.quantity,
    startAt: booking.start_at,
  };
  return updateStatementFor(line, attendeeId, pin, !guarded, range, moved);
};

export const lineStatementFor = (
  line: DesiredListingLine,
  attendeeId: number,
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
  allowOverbook: boolean,
) => {
  const edit = planLine(line, existingByKey, allowOverbook);
  return { guarded: edit.guarded, statement: writeLine(attendeeId, edit) };
};

/** The stored rows the desired line set no longer names. */
const removedLines = (
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
): ListingAttendeeRow[] => {
  const desiredKeys = new Set(desired.map((line) => line.key));
  return mapNotNullish(([key, row]: [string, ListingAttendeeRow]) =>
    desiredKeys.has(key) ? null : row,
  )(existingByKey);
};

/** What an edit does with the answers of a line that it removes. A removed
 * line takes its answers with it, so the default refuses the edit. */
export type RemovedLineAnswers = "refuse" | "delete";

/** The rule for a caller that did, or did not, ask to delete the answers. */
export const removedLineAnswersFor = (
  deleteAnswers: boolean,
): RemovedLineAnswers => (deleteAnswers ? "delete" : "refuse");

/** True for a booking row that holds answers. */
const holdsAnswers = (row: Node<"listing_attendees">) =>
  from(tables.attendee_answers)
    .where((answer) => equal(answer.bookingRowId, row.id))
    .exists();

/** Abort before deleting a row that now holds a live subscription, active stock,
 *  or (when refused) answers. */
const removedRowGuard = (
  attendeeId: number,
  booking: ListingAttendeeRow,
  answers: RemovedLineAnswers,
): SqlStatement =>
  bookingRowAbortGuard(attendeeId, booking, (row) =>
    or(
      among(row.subscriptionStatus, CANCELLABLE_STATUSES),
      holdsActiveAllocations(row),
      answers === "refuse" && holdsAnswers(row),
    ),
  );

const existingAndNewLines = partition((edit: PlannedLine) => edit.line.exists);

/** Move existing rows before new lines take their slots. Every removed,
 *  changed, or added row must affect a row or abort the batch. */
const editStatements = (
  attendeeId: number,
  removed: readonly ListingAttendeeRow[],
  { lines, stock }: EditPlan,
  answers: RemovedLineAnswers,
): SqlStatement[] => {
  const statements = [
    ...stock.map((booking) =>
      bookingRowAbortGuard(attendeeId, booking, holdsActiveAllocations),
    ),
    ...removed.flatMap((booking) => [
      removedRowGuard(attendeeId, booking, answers),
      ...deleteBookingRowWithTerminalAllocations(
        inBookingSnapshot(attendeeId, booking),
      ),
      CAPACITY_GUARD,
    ]),
  ];
  for (const group of existingAndNewLines(lines)) {
    for (const edit of group) {
      if (edit.change?.unchanged) continue;
      statements.push(writeLine(attendeeId, edit), CAPACITY_GUARD);
    }
  }
  return statements;
};

export const buildAttendeeEditBatch = (
  attendeeId: number,
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
  { allowOverbook, removedLineAnswers }: EditRules,
): SqlStatement[] =>
  editStatements(
    attendeeId,
    removedLines(desired, existingByKey),
    planLines(desired, existingByKey, allowOverbook),
    removedLineAnswers,
  );

/** How an edit treats capacity and the answers of removed lines. */
type EditRules = {
  allowOverbook: boolean;
  removedLineAnswers: RemovedLineAnswers;
};

/** The choices of one edit. Each one has a safe default: no overbooking, a
 * refusal to delete answers, and no extra writes. */
export type AttendeeEditOptions = Partial<EditRules> & {
  existingLines?: readonly ExistingLine[] | undefined;
  work?: AttendeeEditWork;
};

const listingIdsForBookingsWhere =
  (predicate: (row: Node<"listing_attendees">) => Condition) =>
  async (
    attendeeId: number,
    bookings: readonly ListingAttendeeRow[],
  ): Promise<number[]> => {
    if (bookings.length === 0) return [];
    const rows = await queryAllPrimary<{ listing_id: number }>(
      matchingBookingListingIds(attendeeId, bookings, predicate),
    );
    return rows.map((found) => found.listing_id);
  };

const allocatedListingIdsForBookings = listingIdsForBookingsWhere(
  holdsActiveAllocations,
);
export const answeredListingIds = listingIdsForBookingsWhere(holdsAnswers);

const readRefusalListingIds = async (
  attendeeId: number,
  stockTargets: readonly ListingAttendeeRow[],
  removed: readonly ListingAttendeeRow[],
): Promise<readonly [number[], number[]]> => {
  const [stockResult, answerResult] = await queryBatchPrimary([
    matchingBookingListingIds(attendeeId, stockTargets, holdsActiveAllocations),
    matchingBookingListingIds(attendeeId, removed, holdsAnswers),
  ]);
  return [
    resultRows<{ listing_id: number }>(stockResult).map(
      (row) => row.listing_id,
    ),
    resultRows<{ listing_id: number }>(answerResult).map(
      (row) => row.listing_id,
    ),
  ];
};

const refused = (
  reason: AttendeeUpdateFailureReason,
  listingIds: number[] = [],
): UpdateAttendeeAtomicResult => ({ listingIds, reason, success: false });

const capacityLines = mapNotNullish((edit: PlannedLine) =>
  edit.guarded ? edit.line : null,
);

const livePlanIds = mapNotNullish((booking: ListingAttendeeRow) =>
  isCancellable(booking.subscription_status) ? booking.listing_id : null,
);

const commitAttendeeEdit = async (
  statements: SqlStatement[],
): Promise<UpdateAttendeeAtomicResult> => {
  // A race after preflight must abort the whole batch, including PII writes.
  try {
    await executeBatchWithResults(statements);
  } catch (error) {
    if (isBookingWriteGuardFailure(error)) return refused("booking_changed");
    throw error;
  }
  return { success: true };
};

export const applyAttendeeAtomicEdit = async (
  attendeeId: number,
  pii: AttendeePii,
  desired: DesiredListingLine[],
  {
    allowOverbook = false,
    existingLines,
    removedLineAnswers = "refuse",
    work = { after: [], before: [] },
  }: AttendeeEditOptions = {},
): Promise<UpdateAttendeeAtomicResult> => {
  if (desired.length === 0) return refused("no_lines");
  if (hasDuplicateBookingSlot(desired)) return refused("capacity_exceeded");

  const existing = existingLines ?? (await loadExistingLines(attendeeId));
  const existingByKey = new Map(existing.map((e) => [e.key, e.booking]));
  if (desired.some((line) => line.exists && !existingByKey.has(line.key))) {
    return refused("booking_changed");
  }

  // A removed subscription takes precedence over other refusals.
  const removed = removedLines(desired, existingByKey);
  const lostPlans = livePlanIds(removed);
  if (lostPlans.length > 0) return refused("subscription_live", lostPlans);

  const plan = planLines(desired, existingByKey, allowOverbook);
  const stockTargets = [...removed, ...plan.stock];
  const [stockBlocked, answered] =
    removedLineAnswers === "refuse" && removed.length > 0
      ? await readRefusalListingIds(attendeeId, stockTargets, removed)
      : [await allocatedListingIdsForBookings(attendeeId, stockTargets), []];
  if (stockBlocked.length > 0) return refused("stock_allocated", stockBlocked);
  if (answered.length > 0) return refused("answers_held", answered);

  if (!allowOverbook) {
    const unfit = await unfitListingIds(capacityLines(plan.lines), attendeeId);
    if (unfit.length > 0) return refused("capacity_exceeded", unfit);
  }

  return commitAttendeeEdit([
    ...work.before,
    ...(await attendeePiiWriteStatements(attendeeId, pii)),
    ...editStatements(attendeeId, removed, plan, removedLineAnswers),
    ...work.after,
  ]);
};

/** Re-export so route handlers can build the input type without importing
 * the DB layer's internal module path. */
export type { AttendeePii };
