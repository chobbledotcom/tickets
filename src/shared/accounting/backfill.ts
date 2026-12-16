/**
 * One-shot backfill of the transfers ledger from existing booking rows.
 *
 * No production modifier or reservation ever existed, so every historical
 * booking is paid in full. One event group per attendee mirrors the live flow,
 * so a later refund still finds a single booking order.
 *
 * An attendee's legs and row-stamp always land together, which lets the guard
 * skip an attendee already carrying legs. `INSERT OR IGNORE` on the unique
 * reference makes a re-run a no-op.
 */

import { ATTENDEE } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import { asOrderLegs, mapBooking, mapRefund } from "#accounting/mappers.ts";
import { readMeasuresByAccount } from "#accounting/measure-reads.ts";
import { countOf, oneAccount, touching } from "#accounting/projection-sql.ts";
import { insertIfNewStatements } from "#accounting/rows.ts";
import { executeBatch, queryAll, queryIdColumn } from "#db/client.ts";
import {
  type Expr,
  equal,
  literal,
  type Operand,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { type SqlStatement, sql, sqlList } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { iterateUntilAsync, mapSequential, sumOf } from "#fp";
import type { TransferInput } from "#shared/ledger/types.ts";
import { nowIso } from "#shared/now.ts";
import { toCanonicalIso } from "#shared/payment-helpers.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";

/** One paid `listing_attendees` row joined to its attendee's booking time. */
type PaidRow = {
  attendee_id: number | bigint;
  listing_id: number | bigint;
  price_paid: number | bigint;
  refunded: number | bigint;
  created: string;
};

/** A leg INSERT or row-stamp UPDATE the backfill writes to the database. */

/**
 * The backfill costs O(pages) edge subrequests, not one per attendee. A
 * round-trip-per-attendee backfill blew the inline migration's budget and got
 * the isolate evicted mid-run. The lock stayed held, and every request 503ed.
 *
 * The ceiling is libsql's 32766 bound-variable limit. {@link alreadyLedgered}
 * binds each id of a page once, and the row read binds it once more, so a
 * page holds at most ~16k attendees. 5000 leaves
 * wide margin and still clears a 100k-attendee site in ~20 round-trips.
 */
const ATTENDEE_PAGE = 5000;

/** The next page of attendee ids holding a paid booking row, after `afterId`. */
const nextPaidAttendeeIds = (
  afterId: number,
  pageSize: number,
): Promise<number[]> =>
  queryIdColumn(
    sql`SELECT DISTINCT attendee.attendee_id AS id FROM listing_attendees AS attendee WHERE attendee.price_paid > 0 AND attendee.attendee_id > ${afterId} ORDER BY attendee.attendee_id LIMIT ${pageSize}`,
  );

/** Every paid row for a page of attendees, ordered for stable grouping. */
const paidRowsForAttendees = (ids: number[]): Promise<PaidRow[]> =>
  queryAll<PaidRow>(
    sql`SELECT listingAttendee.attendee_id, listingAttendee.listing_id, listingAttendee.price_paid, listingAttendee.refunded, attendee.created FROM listing_attendees AS listingAttendee JOIN attendees AS attendee ON attendee.id = listingAttendee.attendee_id WHERE listingAttendee.price_paid > 0 AND listingAttendee.attendee_id IN (${sqlList(ids)}) ORDER BY listingAttendee.attendee_id, listingAttendee.listing_id`,
  );

/** The ids, among `ids`, whose attendee account already holds ledger legs — a
 *  booking the live dual-write path recorded, which the backfill must not
 *  repost. */
const alreadyLedgered = async (ids: number[]): Promise<Set<string>> => {
  const legs = await readMeasuresByAccount(ids, (id) => ({
    legs: countOf(touching(oneAccount(ATTENDEE, id))),
  }));
  return new Set(
    [...legs].filter(([, row]) => row.legs > 0).map(([id]) => String(id)),
  );
};

/** Build the booking — and, when refunded, refund — legs for one attendee. */
const attendeeLegs = async (
  attendeeId: number,
  rows: PaidRow[],
): Promise<TransferInput[]> => {
  const [first] = firstOf(rows, `backfill: attendee ${attendeeId} has no rows`);
  const occurredAt = toCanonicalIso(first.created);
  if (occurredAt === undefined) {
    throw new Error(
      `backfill: attendee ${attendeeId} has an unparseable created time ` +
        `"${first.created}"`,
    );
  }
  const bookingLegs = await mapBooking({
    amountPaid: sumOf((row: PaidRow) => Number(row.price_paid))(rows),
    attendeeId,
    bookingFee: 0,
    eventId: `backfill:att:${attendeeId}`,
    lines: rows.map((row) => ({
      gross: Number(row.price_paid),
      listingId: Number(row.listing_id),
    })),
    modifiers: [],
    occurredAt,
  });
  // A historical refund is a whole-payment provider refund (every booking is
  // paid in full, refunded in full, or free — no partials). `markRefunded`
  // flags only the one listing row the admin acted on, so a multi-listing order
  // can carry the flag on a single line. Treat any flagged line as a full-order
  // refund and reverse the whole booking rather than under-reversing it.
  if (!rows.some((row) => Number(row.refunded) !== 0)) return bookingLegs;
  const refundLegs = await mapRefund({
    occurredAt,
    orderLegs: asOrderLegs(bookingLegs),
  });
  return [...bookingLegs, ...refundLegs];
};

/** The UPDATE that writes an attendee's rows' `ledger_event_group` link — what
 *  the per-row amount-paid projection keys on. `eventGroup` is the value or
 *  the SQL expression producing the event group. Only
 *  rows still missing their link are filled. An attendee who already carries
 *  two orders' stamps (a merge target) then keeps each order's rows on
 *  that order's legs. */
const stampUpdate = (
  eventGroup: Operand<string>,
  attendeeId: number,
): SqlStatement =>
  update(tables.listing_attendees, { ledgerEventGroup: eventGroup }).where({
    attendeeId: attendeeId,
    ledgerEventGroup: "",
  });

/** Stamp the row→event link with a known event group (a just-built booking's). */
const stampStatement = (attendeeId: number, eventGroup: string): SqlStatement =>
  stampUpdate(eventGroup, attendeeId);

/** The event group of an attendee's first sale leg. Null with no sale leg. */
const saleEventGroup = (attendeeId: number): Expr<string | null> =>
  from(tables.transfers)
    .where((transfer) => [
      equal(transfer.sourceType, literal(ATTENDEE)),
      equal(transfer.sourceId, String(attendeeId)),
      equal(transfer.kind, literal(KIND.sale)),
    ])
    .limit(1)
    .scalar((transfer) => transfer.eventGroup);

/** Stamp the row→event link for an already-ledgered attendee from their existing
 *  booking's sale leg, in one statement (so no read-then-write and no re-post).
 *  COALESCE to '' when no sale leg exists, which the projection reads as 0. */
const stampFromExistingStatement = (attendeeId: number): SqlStatement =>
  stampUpdate(
    valued(sql`COALESCE(${saleEventGroup(attendeeId)}, '')`),
    attendeeId,
  );

/** The leg-INSERT and row-stamp statements for one not-yet-ledgered attendee.
 *  The stamp uses the order's booking event group — the first leg's, since
 *  booking legs precede any refund legs. The per-row amount-paid projection
 *  then resolves exactly this booking's sale leg. It sits in the same group as
 *  the inserts, so the rows and their legs always land in one batch together. */
const attendeeStatements = async (
  attendeeId: number,
  rows: PaidRow[],
  recordedAt: string,
): Promise<SqlStatement[]> => {
  const legs = await attendeeLegs(attendeeId, rows);
  const [firstLeg] = firstOf(
    legs,
    `backfill: attendee ${attendeeId} produced no legs`,
  );
  return [
    ...insertIfNewStatements(legs, recordedAt),
    stampStatement(attendeeId, firstLeg.eventGroup),
  ];
};

/**
 * Backfill the ledger from every existing paid booking. Idempotent:
 * already-ledgered attendees are skipped and the deterministic references plus
 * `INSERT OR IGNORE` make a re-run write nothing. `pageSize` (the per-batch
 * attendee count, defaulting to the edge-budget {@link ATTENDEE_PAGE}) is
 * lowered in tests to exercise the multi-page cursor.
 */
export const backfillTransfers = (
  pageSize: number = ATTENDEE_PAGE,
): Promise<void> =>
  iterateUntilAsync<number, void>(0, async (afterId) => {
    const attendeeIds = await nextPaidAttendeeIds(afterId, pageSize);
    if (attendeeIds.length === 0) return { done: true, value: undefined };
    const ledgered = await alreadyLedgered(attendeeIds);
    const groups = Map.groupBy(await paidRowsForAttendees(attendeeIds), (row) =>
      Number(row.attendee_id),
    );
    const recordedAt = nowIso();
    const batches = await mapSequential(
      ([attendeeId, rows]: readonly [number, PaidRow[]]) =>
        // Already ledgered by the live dual-write path: do not re-post. Still
        // stamp the row→event link from the existing booking's sale leg, so the
        // per-row amount-paid projection resolves it. On the shipping path the
        // ledger is empty here, so this branch never runs — it is deploy-order
        // robustness, matching the skip-already-ledgered guard it pairs with.
        ledgered.has(String(attendeeId))
          ? Promise.resolve([stampFromExistingStatement(attendeeId)])
          : attendeeStatements(attendeeId, rows, recordedAt),
    )([...groups]);
    // The whole page in one batch (one round-trip). Each attendee's legs and
    // stamp stay together in a single transaction, and the migration spends
    // O(pages) edge subrequests rather than one per attendee.
    await executeBatch(batches.flat());
    return {
      done: false,
      next: requireValue(attendeeIds.at(-1), "backfill: empty attendee page"),
    };
  });
