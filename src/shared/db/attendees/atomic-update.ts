/** A preflight catches common refusals. The batch guards close the race
 * between that check and the write. Only a service event can lose all lines. */

import type {
  AttendeePii,
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import type { StoredBooking } from "#db/attendees/booking-review.ts";
import {
  type BookingRowPin,
  bookingRowAbortGuard,
  bookingSlotVacantGuard,
  inBookingSnapshot,
  matchingBookingListingIds,
} from "#db/attendees/booking-rows.ts";
import {
  type BookingSlotColumns,
  bookingSlotKey,
  hasDuplicateBookingSlot,
  slotOfRow,
} from "#db/attendees/booking-slot.ts";
import {
  buildCapacityCheckedInsert,
  unfitListingIds,
} from "#db/attendees/capacity/checks.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { bookingGuardIndex } from "#db/attendees/create-batch.ts";
import { attendeePiiWriteStatements } from "#db/attendees/pii-write.ts";
import { LISTING_ATTENDEE_ROW_COLS } from "#db/attendees/queries.ts";
import { capacityConditionFor } from "#db/capacity.ts";
import {
  executeBatchWithResults,
  queryAll,
  queryAllPrimary,
  queryBatchPrimary,
  resultRows,
} from "#db/client.ts";
import { abortUnless } from "#db/guarded-writes.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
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
import { objectMetadata } from "#shared/object-tag.ts";

/** A capacity check can affect no rows without an error. Break NOT NULL
 * in that case so that the batch rolls back the other writes as well. */
export const CAPACITY_GUARD: SqlStatement = abortUnless(
  sql`listing_attendees (listing_id, attendee_id, quantity)`,
  sql`NULL, NULL, 1`,
)(sql`changes() != 0`);

const editGuards = objectMetadata<SqlStatement, "changed" | "protected">();
const changedGuard = editGuards.attach(sql`${CAPACITY_GUARD}`, "changed");

/** A zero quantity hides a line from run sheets. Clear its old legs too. */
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

export type ExistingLine<Row extends BookingSlotColumns = StoredBooking> = {
  key: string;
  booking: Row;
};

/** Index pre-fetched booking lines by their slot key. */
export const existingByKeyMap = (
  existing: readonly ExistingLine[],
): Map<string, StoredBooking> =>
  new Map(existing.map(({ booking, key }) => [key, booking]));

/** The distinct listing ids an attendee's existing lines book, in line order. */
export const existingListingIds = (
  existing: readonly ExistingLine[],
): number[] => unique(existing.map((line) => line.booking.listing_id));

export type AttendeeEditWork = {
  before: SqlStatement[];
  after: SqlStatement[];
  /** Only the caller knows what its first guard protects. */
  onGuardFailure?: (
    guard: "capacity" | "protected" | "changed",
  ) => Promise<never>;
};

export const loadExistingLines = async (
  attendeeId: number,
): Promise<ExistingLine[]> => {
  const read = sql`SELECT id, ${LISTING_ATTENDEE_ROW_COLS}
     FROM listing_attendees WHERE attendee_id = ${attendeeId}
     ORDER BY start_at, listing_id`;
  const rows = await runWithPrimaryReads(() => queryAll<StoredBooking>(read));
  return rows.map((booking) => ({ booking, key: lineKeyFromBooking(booking) }));
};

/** The form keeps the original slot key even when the date changes. */
export const lineKeyFromBooking = (booking: BookingSlotColumns): string =>
  bookingSlotKey(...slotOfRow(booking));

type PlannedLine = {
  line: DesiredListingLine;
  guarded: boolean;
  change: {
    booking: StoredBooking;
    moved: boolean;
    range: { startAt: string | null; endAt: string | null };
    stockGuard: StoredBooking | null;
    unchanged: boolean;
  } | null;
};

/** A positive quantity change needs capacity but can keep its stock. */
const bookingChange = (line: DesiredListingLine, booking: StoredBooking) => {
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
  existingByKey: ReadonlyMap<string, StoredBooking>,
): boolean => {
  const booking = existingByKey.get(line.key);
  return booking !== undefined && bookingChange(line, booking).unchanged;
};

const planLine = (
  line: DesiredListingLine,
  existingByKey: ReadonlyMap<string, StoredBooking>,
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
  existingByKey: ReadonlyMap<string, StoredBooking>,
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
  booking: BookingRowPin,
  skipCapacityGuard: boolean,
  { startAt, endAt } = dateToStartEnd(line.date, line.durationDays),
  writeDates = true,
): SqlStatement => {
  // Overbooking bypasses capacity, never the reviewed row or its dates.
  const changes = update(tables.listing_attendees, (row) => ({
    checkedIn: valued<number>(sql`MIN(${row.checkedIn}, ${line.quantity})`),
    ...(writeDates ? { endAt, startAt } : {}),
    quantity: line.quantity,
    ...noQuantityResetColumns(line.quantity),
  }));
  const matches = inBookingSnapshot(attendeeId, booking);
  return changes.where((row) => [
    ...matches(row),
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
  return updateStatementFor(line, attendeeId, booking, !guarded, range, moved);
};

export const lineStatementFor = (
  line: DesiredListingLine,
  attendeeId: number,
  existingByKey: ReadonlyMap<string, StoredBooking>,
  allowOverbook: boolean,
) => {
  const edit = planLine(line, existingByKey, allowOverbook);
  return { guarded: edit.guarded, statement: writeLine(attendeeId, edit) };
};

/** The stored rows the desired line set no longer names. */
const removedLines = (
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, StoredBooking>,
): StoredBooking[] => {
  const desiredKeys = new Set(desired.map((line) => line.key));
  return mapNotNullish(([key, row]: [string, StoredBooking]) =>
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

const vacancyGuards = (
  attendeeId: number,
  { change, line }: PlannedLine,
): SqlStatement[] => {
  const { startAt } =
    change?.range ?? dateToStartEnd(line.date, line.durationDays);
  if (change?.booking.start_at === startAt) return [];
  const slot = {
    listing_id: line.listingId,
    package_group_id:
      change?.booking.package_group_id ?? line.packageGroupId ?? 0,
    parent_listing_id: change?.booking.parent_listing_id ?? 0,
    start_at: startAt,
  };
  const guard = bookingSlotVacantGuard(attendeeId, slot, change?.booking.id);
  return [editGuards.attach(guard, "changed")];
};

const writeEditStatements = (
  attendeeId: number,
  edit: PlannedLine,
): SqlStatement[] => {
  if (edit.change?.unchanged) return [];
  return [
    ...vacancyGuards(attendeeId, edit),
    writeLine(attendeeId, edit),
    edit.guarded ? CAPACITY_GUARD : changedGuard,
  ];
};

const editStatements = (
  attendeeId: number,
  removed: readonly StoredBooking[],
  { lines, stock }: EditPlan,
  answers: RemovedLineAnswers,
): SqlStatement[] => [
  ...stock.map((booking) =>
    editGuards.attach(
      bookingRowAbortGuard(attendeeId, booking, holdsActiveAllocations),
      "changed",
    ),
  ),
  ...removed.flatMap((booking) => [
    editGuards.attach(
      removedRowGuard(attendeeId, booking, answers),
      "protected",
    ),
    ...deleteBookingRowWithTerminalAllocations(
      inBookingSnapshot(attendeeId, booking),
    ),
    changedGuard,
  ]),
  ...existingAndNewLines(lines).flatMap((group) =>
    group.flatMap((edit) => writeEditStatements(attendeeId, edit)),
  ),
];

export const buildAttendeeEditBatch = (
  attendeeId: number,
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, StoredBooking>,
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

/** Only service events can release all their holds. */
export type AttendeeEditOptions = Partial<EditRules> & {
  allowEmptyLines?: boolean;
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
  answerRule: RemovedLineAnswers,
): Promise<readonly [number[], number[]]> => {
  if (answerRule !== "refuse" || removed.length === 0) {
    return [await allocatedListingIdsForBookings(attendeeId, stockTargets), []];
  }
  const [stock, answers] = await queryBatchPrimary([
    matchingBookingListingIds(attendeeId, stockTargets, holdsActiveAllocations),
    matchingBookingListingIds(attendeeId, removed, holdsAnswers),
  ]);
  const ids = (result: typeof stock) =>
    resultRows<{ listing_id: number }>(result).map((row) => row.listing_id);
  return [ids(stock), ids(answers)];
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
  work: AttendeeEditWork,
): Promise<UpdateAttendeeAtomicResult> => {
  try {
    await executeBatchWithResults(statements);
  } catch (error) {
    const index = bookingGuardIndex(error);
    if (work.onGuardFailure && index === 0 && work.before.length > 0) {
      return work.onGuardFailure("changed");
    }
    const failed = statements[index];
    const guard =
      failed === CAPACITY_GUARD
        ? "capacity"
        : failed && editGuards.read(failed);
    if (!guard) throw error;
    return work.onGuardFailure
      ? work.onGuardFailure(guard)
      : refused("booking_changed");
  }
  return { success: true };
};

export const applyAttendeeAtomicEdit = async (
  attendeeId: number,
  pii: AttendeePii,
  desired: DesiredListingLine[],
  {
    allowEmptyLines = false,
    allowOverbook = false,
    existingLines,
    removedLineAnswers = "refuse",
    work = { after: [], before: [] },
  }: AttendeeEditOptions = {},
): Promise<UpdateAttendeeAtomicResult> => {
  if (!allowEmptyLines && desired.length === 0) return refused("no_lines");
  if (hasDuplicateBookingSlot(desired)) return refused("capacity_exceeded");
  const existing = existingLines ?? (await loadExistingLines(attendeeId));
  const existingByKey = existingByKeyMap(existing);
  if (desired.some((line) => line.exists && !existingByKey.has(line.key))) {
    return refused("booking_changed");
  }
  // A removed subscription takes precedence over other refusals.
  const removed = removedLines(desired, existingByKey);
  const lostPlans = livePlanIds(removed);
  if (lostPlans.length > 0) return refused("subscription_live", lostPlans);
  const plan = planLines(desired, existingByKey, allowOverbook);
  const [stockBlocked, answered] = await readRefusalListingIds(
    attendeeId,
    [...removed, ...plan.stock],
    removed,
    removedLineAnswers,
  );
  if (stockBlocked.length > 0) return refused("stock_allocated", stockBlocked);
  if (answered.length > 0) return refused("answers_held", answered);
  if (!allowOverbook) {
    const unfit = await unfitListingIds(capacityLines(plan.lines), attendeeId);
    if (unfit.length > 0) return refused("capacity_exceeded", unfit);
  }
  const statements = [
    ...work.before,
    ...(await attendeePiiWriteStatements(attendeeId, pii)),
    ...editStatements(attendeeId, removed, plan, removedLineAnswers),
    ...work.after,
  ];
  return commitAttendeeEdit(statements, work);
};

export type { AttendeePii };
