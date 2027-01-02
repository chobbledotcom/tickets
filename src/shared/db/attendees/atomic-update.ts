/** A preflight catches common refusals. The batch guards close the race
 * between that check and the write. Only a service event can lose all lines. */

import type {
  AttendeePii,
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import {
  buildCapacityCheckedInsert,
  unfitListingIds,
} from "#db/attendees/capacity/checks.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { capacityConditionFor } from "#db/capacity.ts";
import { executeBatchWithResults } from "#db/client.ts";
import {
  knownPart,
  type PagePart,
  projectPageRows,
  readPart,
} from "#db/fill-together.ts";
import { abortUnless } from "#db/guarded-writes.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { among, and, or, valued, whereTail } from "#db/select/expression.ts";
import { tableNode } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  typedSql,
} from "#db/sql.ts";
import { type Changes, deleteFrom, update } from "#db/write.ts";
import { partition, requiredMapValue, unique } from "#fp";
import {
  CANCELLABLE_STATUSES,
  isCancellable,
} from "#payment/subscription-machine-spec.ts";
import type { AttendeeUpdateFailureReason } from "#shared/attendees/failures.ts";
import { objectMetadata } from "#shared/object-tag.ts";
import type { StoredBooking } from "./booking-review.ts";
import {
  type BookingRowPin,
  inBookingSlot,
  inBookingSnapshot,
} from "./booking-rows.ts";
import {
  type BookingSlotColumns,
  bookingSlotKey,
  hasDuplicateBookingSlot,
} from "./booking-slot.ts";
import { bookingGuardIndex } from "./create-batch.ts";
import { attendeePiiWriteStatements } from "./pii-write.ts";
import { LISTING_ATTENDEE_ROW_COLS } from "./queries.ts";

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
export type ExistingLine<Row extends BookingSlotColumns = StoredBooking> = {
  key: string;
  booking: Row;
};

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
    guard: "changed" | "capacity" | "protected",
  ) => Promise<never>;
};
/** Page part for all current listing_attendees rows of an attendee. */
export const existingLinesPart = (
  attendeeId: number,
): PagePart<ExistingLine[]> =>
  projectPageRows(
    typedSql<RowsStatement<StoredBooking>>(
      sql`SELECT id, ${LISTING_ATTENDEE_ROW_COLS}
       FROM listing_attendees WHERE attendee_id = ${attendeeId}
       ORDER BY start_at, listing_id`,
    ),
    (rows) =>
      rows.map((booking) => ({ booking, key: lineKeyFromBooking(booking) })),
  );

/** Read all current listing_attendees rows for an attendee, with line keys. */
export const loadExistingLines = (
  attendeeId: number,
): Promise<ExistingLine[]> =>
  runWithPrimaryReads(() => readPart(existingLinesPart(attendeeId)));

/** The form keeps the original slot key even when the date changes. */
export const lineKeyFromBooking = (booking: BookingSlotColumns): string =>
  bookingSlotKey(
    booking.listing_id,
    booking.start_at,
    booking.parent_listing_id,
    booking.package_group_id,
  );

const preflightCapacityFailure = async (
  attendeeId: number,
  desired: DesiredListingLine[],
  existingByKey: ReadonlyMap<string, StoredBooking>,
  allowOverbook: boolean,
): Promise<{
  success: false;
  reason: "capacity_exceeded";
  listingIds: number[];
} | null> => {
  if (allowOverbook) return null;
  const changed = desired.filter(
    (line) => !isUnchangedLine(line, existingByKey),
  );
  if (changed.length === 0) return null;
  const listingIds = await unfitListingIds(
    changed.map(lineBooking),
    attendeeId,
  );
  return listingIds.length > 0
    ? { listingIds, reason: "capacity_exceeded", success: false }
    : null;
};

/** Unchanged lines can stay on inactive listings. */
export const isUnchangedLine = (
  line: DesiredListingLine,
  existingByKey: ReadonlyMap<string, StoredBooking>,
): boolean => {
  const existing = existingByKey.get(line.key);
  if (!existing || existing.quantity !== line.quantity) return false;
  const { startAt, endAt } = lineRange(line);
  return existing.start_at === startAt && existing.end_at === endAt;
};

/** Overbooking bypasses capacity, never the identity of the reviewed row. */
export const updateStatementFor = (
  line: DesiredListingLine,
  attendeeId: number,
  booking: BookingRowPin,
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
  const slot = inBookingSnapshot(attendeeId, booking);
  return changes.where((row) => [
    ...slot(row),
    skipCapacityGuard ? true : capacityConditionFor(line, attendeeId),
  ]);
};

export const lineStatementFor = (
  line: DesiredListingLine,
  attendeeId: number,
  existingByKey: ReadonlyMap<string, StoredBooking>,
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
      requiredMapValue(existingByKey, line.key),
      skipGuard,
    ),
  };
};

/** The stored rows the desired line set no longer names. */
const removedLines = (
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, StoredBooking>,
): StoredBooking[] => {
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

/** SQLite treats two null dates as distinct in a unique index. */
export const bookingSlotVacantGuard = (
  attendeeId: number,
  slot: BookingSlotColumns,
): SqlStatement =>
  editGuards.attach(slotGuard(attendeeId, slot, null), "changed");

/** A removal checks protected data. A move or insert requires a vacant slot. */
const slotGuard = (
  attendeeId: number,
  booking: BookingSlotColumns,
  answers: RemovedLineAnswers | null,
): SqlStatement => {
  const row = tableNode(tables.listing_attendees, "listingAttendee");
  return sql`INSERT INTO listing_attendees (listing_id, attendee_id, quantity)
    SELECT NULL, NULL, 1 FROM listing_attendees AS listingAttendee${whereTail([
      ...inBookingSlot(attendeeId, booking)(row),
      answers === null ||
        or(
          among(row.subscriptionStatus, CANCELLABLE_STATUSES),
          answers === "refuse" && HOLDS_ANSWERS,
        ),
    ])}`;
};

const existingAndNewLines = partition(
  (line: DesiredListingLine) => line.exists,
);

const vacancyGuards = (
  attendeeId: number,
  line: DesiredListingLine,
  existingByKey: ReadonlyMap<string, StoredBooking>,
): SqlStatement[] => {
  const source = line.exists ? requiredMapValue(existingByKey, line.key) : null;
  const { startAt } = lineRange(line);
  if (source?.start_at === startAt) return [];
  return [
    bookingSlotVacantGuard(attendeeId, {
      listing_id: line.listingId,
      package_group_id: source?.package_group_id ?? line.packageGroupId ?? 0,
      parent_listing_id: source?.parent_listing_id ?? 0,
      start_at: startAt,
    }),
  ];
};

/** Every change must affect a row, even if the caller allows overbooking. */
export const buildAttendeeEditBatch = (
  attendeeId: number,
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, StoredBooking>,
  { allowOverbook, removedLineAnswers }: EditRules,
): SqlStatement[] => {
  const [existingLines, newLines] = existingAndNewLines(desired);
  const lineStatements = (line: DesiredListingLine): SqlStatement[] => {
    const { guarded, statement } = lineStatementFor(
      line,
      attendeeId,
      existingByKey,
      allowOverbook,
    );
    return [
      ...vacancyGuards(attendeeId, line, existingByKey),
      statement,
      guarded ? CAPACITY_GUARD : changedGuard,
    ];
  };
  return [
    ...removedLines(desired, existingByKey).flatMap((booking) => [
      editGuards.attach(
        slotGuard(attendeeId, booking, removedLineAnswers),
        "protected",
      ),
      deleteFrom(tables.listing_attendees).where(
        inBookingSnapshot(attendeeId, booking),
      ),
      changedGuard,
    ]),
    ...existingLines.flatMap(lineStatements),
    ...newLines.flatMap(lineStatements),
  ];
};

/** How an edit treats capacity and the answers of removed lines. */
type EditRules = {
  allowOverbook: boolean;
  removedLineAnswers: RemovedLineAnswers;
};

/** The choices of one edit. Each one has a safe default: no empty line sets,
 * no overbooking, a refusal to delete answers, and no extra writes. */
export type AttendeeEditOptions = Partial<EditRules> & {
  allowEmptyLines?: boolean;
  /** The same lines that the caller used to resolve the desired slots. */
  existingByKey?: ReadonlyMap<string, StoredBooking>;
  work?: AttendeeEditWork;
};

/** The listings among these rows that hold answers. */
export const answeredListingsPart = (
  attendeeId: number,
  bookings: readonly ListingAttendeeRow[],
) => {
  if (bookings.length === 0) return knownPart<number[]>([]);
  const row = tableNode(tables.listing_attendees, "listingAttendee");
  const read = typedSql<RowsStatement<{ listing_id: number }>>(
    sql`SELECT DISTINCT listingAttendee.listing_id
      FROM listing_attendees AS listingAttendee${whereTail([
        HOLDS_ANSWERS,
        or(
          ...bookings.map((booking) =>
            and(...inBookingSlot(attendeeId, booking)(row)),
          ),
        ),
      ])}`,
  );
  return projectPageRows(
    read,
    (rows) => rows.map((found) => found.listing_id),
    () => true,
  );
};

export const bookingGuardKind = (failed: SqlStatement | undefined) =>
  failed === CAPACITY_GUARD ? "capacity" : failed && editGuards.read(failed);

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
    const guard = bookingGuardKind(statements[index]);
    if (!guard) throw error;
    return work.onGuardFailure
      ? work.onGuardFailure(guard)
      : { listingIds: [], reason: "booking_changed", success: false };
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
    existingByKey: supplied,
    removedLineAnswers = "refuse",
    work = { after: [], before: [] },
  }: AttendeeEditOptions = {},
): Promise<UpdateAttendeeAtomicResult> => {
  if (!allowEmptyLines && desired.length === 0) {
    return { listingIds: [], reason: "no_lines", success: false };
  }

  // Reject duplicate booking slots up front. Two desired lines on the same
  // slot will collide on the unique index. Not a capacity shortfall, so no
  // specific listing is named.
  if (hasDuplicateBookingSlot(desired)) {
    return { listingIds: [], reason: "capacity_exceeded", success: false };
  }

  const existingByKey =
    supplied ?? existingByKeyMap(await loadExistingLines(attendeeId));
  if (
    desired.some(
      (line) =>
        line.exists &&
        existingByKey.get(line.key)?.listing_id !== line.listingId,
    )
  ) {
    return { listingIds: [], reason: "booking_changed", success: false };
  }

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
  // A removed line also takes its answers, so the caller must say so.
  const answered =
    removedLineAnswers === "refuse"
      ? await readPart(answeredListingsPart(attendeeId, removed))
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

  const edits = buildAttendeeEditBatch(attendeeId, desired, existingByKey, {
    allowOverbook,
    removedLineAnswers,
  });
  const statements = [
    ...work.before,
    ...(await attendeePiiWriteStatements(attendeeId, pii)),
    ...edits,
    ...work.after,
  ];
  return commitAttendeeEdit(statements, work);
};

/** Re-export so route handlers can build the input type without importing
 * the DB layer's internal module path. */
export type { AttendeePii };
