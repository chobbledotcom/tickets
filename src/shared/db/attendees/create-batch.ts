import { bookingLegBatchInsert } from "#accounting/rows.ts";
import { assertPostable } from "#accounting/store.ts";
import type {
  EncryptedAttendeeData,
  ListingBooking,
} from "#db/attendee-types.ts";
import { attendeeIdOfToken } from "#db/attendees/reads.ts";
import {
  executeBatchWithResults,
  resultRows,
  type TxScope,
  withTransaction,
} from "#db/client.ts";
import { abortUnless } from "#db/guarded-writes.ts";
import {
  allModifiersInStockCondition,
  type ModifierUsage,
  usageInsert,
} from "#db/modifier-usage.ts";
import { batchFinalizeStatements } from "#db/payment-finalize.ts";
import { notNullGuardFailureAt } from "#db/query.ts";
import { type Expr, valued } from "#db/select/expression.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlJoin, sqlList } from "#db/sql.ts";
import { update } from "#db/write.ts";
import type { TaggedPaymentReference } from "#payment/provider-reference.ts";
import type { TransferInput } from "#shared/ledger/types.ts";
import { namedError } from "#shared/named-error.ts";
import { nowIso } from "#shared/now.ts";
import { initialTaxAssessmentStatement } from "#shared/tax/store.ts";
import type { TaxAssessment } from "#shared/tax/types.ts";

export type PreparedWrite = {
  enc: EncryptedAttendeeData;
  attendeeInsert: SqlStatement;
  bookingStatements: SqlStatement[];
  activityStatements: SqlStatement[];
  /** The order's booking lines. */
  bookings: ListingBooking[];
};

export type WriteOutcome = { insertId: number };

export type AttendeeCreationWork = (
  tx: TxScope,
  attendeeId: number,
) => Promise<void>;

/** Run each creation work in order on the same transaction. */
export const creationWorkInOrder =
  (...works: AttendeeCreationWork[]): AttendeeCreationWork =>
  async (tx, attendeeId) => {
    for (const work of works) await work(tx, attendeeId);
  };

/** Extra statements a caller rides on the create batch, built once the batch
 * knows the attendee's ticket token. They run inside the same atomic boundary,
 * so a failure in them rolls the whole reservation back. */
export type BatchTail = (tokenIndex: string) => SqlStatement[];

export type BookingBatchPlan = {
  usages: ModifierUsage[];
  legs: TransferInput[];
  bookingGroup: string;
  taxAssessment: TaxAssessment;
  finalize?: {
    paymentReference: TaggedPaymentReference | null;
    sessionId: string;
  };
};

/** Abort the batch if the immediately preceding guarded booking did not insert
 * exactly one row. The deliberate NOT NULL failure rolls back every write. */
const bookingWriteGuard = (): SqlStatement =>
  abortUnless(
    sql`listing_attendees (listing_id, attendee_id, quantity)`,
    sql`NULL, NULL, 1`,
  )(sql`changes() = ${1}`);

const isBookingWriteGuardFailure = notNullGuardFailureAt(
  "listing_attendees.listing_id",
);

const guardedBookings = (statements: SqlStatement[]): SqlStatement[] =>
  statements.flatMap((statement) => [statement, bookingWriteGuard()]);

/** The id of the newly inserted attendee, as a value inside a statement. */
export const attendeeByToken = (tokenIndex: string): Expr<number> =>
  valued(sql`(${attendeeIdOfToken(tokenIndex)})`);

const runAtomicBatch = async (
  prepared: PreparedWrite,
  trailing: SqlStatement[] = [],
): Promise<WriteOutcome | null> => {
  try {
    const results = await executeBatchWithResults([
      prepared.attendeeInsert,
      ...guardedBookings(prepared.bookingStatements),
      ...trailing,
      ...prepared.activityStatements,
      attendeeIdOfToken(prepared.enc.ticketTokenIndex),
    ]);
    const rows = resultRows<{ id: number }>(results[results.length - 1]!);
    return { insertId: Number(rows[0]!.id) };
  } catch (error) {
    if (isBookingWriteGuardFailure(error)) return null;
    throw error;
  }
};

class IncompleteBooking extends namedError("IncompleteBooking") {}

/** Create an attendee, all bookings, caller work, and contact activity in one
 * interactive transaction. */
export const writeWithCreationWork = (
  prepared: PreparedWrite,
  creationWork: AttendeeCreationWork,
): Promise<WriteOutcome | null> =>
  withTransaction<WriteOutcome>(async (tx) => {
    await tx.execute(prepared.attendeeInsert);
    for (const statement of prepared.bookingStatements) {
      if ((await tx.execute(statement)).rowsAffected !== 1) {
        throw new IncompleteBooking();
      }
    }
    const attendeeRows = resultRows<{ id: number }>(
      await tx.execute(attendeeIdOfToken(prepared.enc.ticketTokenIndex)),
    );
    const attendeeId = Number(attendeeRows[0]!.id);
    await creationWork(tx, attendeeId);
    for (const statement of prepared.activityStatements) {
      await tx.execute(statement);
    }
    return { insertId: attendeeId };
  }).catch((error) => {
    if (error instanceof IncompleteBooking) return null;
    throw error;
  });

export const writeAsBatch = (
  prepared: PreparedWrite,
  tail?: BatchTail,
): Promise<WriteOutcome | null> =>
  runAtomicBatch(prepared, tail?.(prepared.enc.ticketTokenIndex));

const noExistingLedgerCondition = (legs: TransferInput[]): SqlStatement => {
  if (legs.length === 0) return sql`1 = 1`;
  const references = legs.map((leg) => leg.reference);
  return sql`NOT EXISTS (SELECT 1 FROM transfers WHERE event_group = ${legs[0]!.eventGroup})
          AND NOT EXISTS (SELECT 1 FROM transfers WHERE reference IN (${sqlList(references)}))`;
};

export const bookingBatchCondition = (plan: BookingBatchPlan): SqlStatement =>
  sqlJoin(
    [
      allModifiersInStockCondition(plan.usages),
      noExistingLedgerCondition(plan.legs),
    ].map((condition) => sql`(${condition})`),
    sql` AND `,
  );

/** Create the attendee, all bookings, modifiers, ledger, tail statements,
 * contact activity, and optional payment finalization in one transaction. */
export const writeAsLedgerBatch = async (
  prepared: PreparedWrite,
  plan: BookingBatchPlan,
  tail?: BatchTail,
): Promise<WriteOutcome | null> => {
  assertPostable(plan.legs);
  const tokenIndex = prepared.enc.ticketTokenIndex;
  const always = sql`1 = 1`;
  const attendeeId = attendeeByToken(tokenIndex);
  const recordedAt = nowIso();
  const usages = plan.usages.map((usage) =>
    usageInsert(usage, attendeeId, always),
  );
  const legs = plan.legs.map((leg) =>
    bookingLegBatchInsert(leg, recordedAt, attendeeId, always),
  );
  // Only a booking that posted legs carries the order's link. A fully-free
  // order's money projects to 0, so its rows read back with an empty group.
  const eventGroup: SqlStatement[] =
    plan.legs.length > 0
      ? [
          update(tables.listing_attendees, {
            ledgerEventGroup: plan.bookingGroup,
          }).where({ attendeeId, ledgerEventGroup: "" }),
        ]
      : [];
  const assessment = await initialTaxAssessmentStatement(
    plan.bookingGroup,
    plan.taxAssessment,
    plan.legs[0]?.occurredAt ?? recordedAt,
    attendeeId,
  );
  const finalize = plan.finalize
    ? await batchFinalizeStatements(
        plan.finalize.sessionId,
        attendeeId,
        plan.finalize.paymentReference,
        prepared.enc.ticketToken,
      )
    : [];
  return runAtomicBatch(prepared, [
    ...usages,
    ...legs,
    ...eventGroup,
    assessment,
    ...finalize,
    ...(tail?.(tokenIndex) ?? []),
  ]);
};
