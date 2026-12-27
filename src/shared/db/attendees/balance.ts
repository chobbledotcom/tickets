/**
 * Settle a reserved attendee's outstanding balance.
 *
 * Money is read from the transfers ledger. The outstanding balance projects as
 * −balanceOf(attendee), and amounts paid project from the booking's sale legs.
 * The settle posts its own balance-payment leg with no PII and no decryption,
 * so it can run in the keyless payment-webhook context. Idempotent: a second
 * call once the balance is cleared is a no-op.
 */

import { attendeeAccount, WORLD } from "#accounting/accounts.ts";
import { KIND } from "#accounting/kinds.ts";
import {
  attendeeOwedSubquery,
  externalCashBalanceSubquery,
  orderTotalSubquery,
  reservationSubtotalSubquery,
} from "#accounting/projection-sql.ts";
import { eventGroup, legReference } from "#accounting/refs.ts";
import { insertStatement } from "#accounting/rows.ts";
import { decrypt } from "#crypto/encryption.ts";
import type { EnvKeyEncrypted } from "#crypto/sealed.ts";
import { logActivity } from "#db/activity-log.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import type { AttendeeCoreBundle } from "#db/attendees/page-read.ts";
import { remainingBalanceFromLedger } from "#db/attendees/select.ts";
import { executeBatchWithResults, queryOne } from "#db/client.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  projectPageRows,
  readPart,
} from "#db/fill-together.ts";
import { type Condition, equal, inQuery } from "#db/select/expression.ts";
import { from, tableNode } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  typedSql,
} from "#db/sql.ts";
import { update } from "#db/write.ts";
import { markOpenInvoicesPaidStatement } from "#features/invoices/db.ts";
import { requirePaidDefaultStatus } from "#features/statuses/db.ts";
import { mapNotNullish, mapParallel, requiredMapValue, sumOf } from "#fp";
import { formatCurrency } from "#shared/currency.ts";
import { nowIso } from "#shared/now.ts";
import { requireValue } from "#shared/required-value.ts";

/**
 * The event group a balance settlement's payment leg posts under, keyed on the
 * paying checkout's session id. This is the single place this key is built.
 * Ledger preflight can check whether a balance session already settled and
 * replay instead of re-settling or refunding an already-paid balance.
 */
export const balanceEventGroup = (sessionId: string): Promise<string> =>
  eventGroup(["balance", sessionId]);

/** Plaintext reservation state for an attendee. */
export type AttendeeBalanceState = {
  statusId: number | null;
  remainingBalance: number;
};

type BalanceRow = {
  status_id: number | null;
  remaining_balance: number;
};

/** The customer page and the payment routes use the same ledger projection. */
export const balanceStateOf = (row: BalanceRow): AttendeeBalanceState => ({
  remainingBalance: Number(row.remaining_balance),
  statusId: row.status_id,
});

/** Only an attendee can pay a balance. */
export const balanceStatePart = (attendeeId: number) =>
  projectPageRows(
    typedSql<RowsStatement<BalanceRow>>(
      sql`SELECT status_id, ${remainingBalanceFromLedger(
        tableNode(tables.attendees, "attendees").id,
      )} FROM attendees WHERE id = ${attendeeId} AND kind = ${ATTENDEE_KIND}`,
    ),
    ([row]) => (row ? balanceStateOf(row) : null),
  );

export const getAttendeeBalanceState = (attendeeId: number) =>
  readPart(balanceStatePart(attendeeId));

/** One product line of an attendee's order (no PII). */
export type OrderLine = {
  listingId: number;
  /** A former package has no public name. Never substitute its member. */
  name: string | null;
  /** The package this line was booked through (0 = standalone or unknown). */
  packageGroupId: number;
  quantity: number;
};

/** A PII-free recap of an attendee's order. */
export type OrderSummary = {
  lines: OrderLine[];
  fullPrice: number;
  reservationSubtotal: number;
  totalQuantity: number;
  depositPaid: number;
};

type OrderRow = {
  listing_id: number;
  package_group_id: number;
  quantity: number;
  display_name: EnvKeyEncrypted | null;
};

/** The money of an order, as its one row gives it. */
type OrderMoneyRow = {
  amount_paid: number;
  full_price: number;
  reservation_subtotal: number;
};

const attendeeOrderMoneyStatement = (attendeeId: number) => {
  const id = String(attendeeId);
  return typedSql<RowsStatement<OrderMoneyRow>>(
    sql`SELECT ${externalCashBalanceSubquery("attendee", id)} AS amount_paid,
               ${orderTotalSubquery("attendee", id)} AS full_price,
               ${reservationSubtotalSubquery("attendee", id)} AS reservation_subtotal`,
  );
};

const orderLine = (
  row: Omit<OrderRow, "display_name">,
  name: string | null,
): OrderLine => ({
  listingId: row.listing_id,
  name,
  packageGroupId: Number(row.package_group_id),
  quantity: row.quantity,
});

const orderLineFromRow = async (row: OrderRow): Promise<OrderLine> =>
  orderLine(
    row,
    row.display_name === null ? null : await decrypt(row.display_name),
  );

/** Exclude deleted listings. Keep the line if only its package disappeared. */
const attendeeOrderLinesStatement = (attendeeId: number) =>
  typedSql<RowsStatement<OrderRow>>(
    sql`SELECT listingAttendee.listing_id,
            listingAttendee.package_group_id,
            listingAttendee.quantity,
            CASE WHEN listingAttendee.package_group_id = 0 THEN listing.name
                 ELSE packageGroup.name END AS display_name
       FROM listing_attendees AS listingAttendee
       JOIN listings AS listing ON listing.id = listingAttendee.listing_id
       LEFT JOIN groups AS packageGroup
         ON packageGroup.id = listingAttendee.package_group_id AND packageGroup.is_package = 1
      WHERE listingAttendee.attendee_id = ${attendeeId} AND listingAttendee.quantity > 0
      ORDER BY listingAttendee.id`,
  );

/** The Edit tab needs the totals, not another copy of the booked lines. */
export const orderMoneyPart = (attendeeId: number) =>
  projectPageRows(attendeeOrderMoneyStatement(attendeeId), ([row]) => {
    const money = requireValue(row, "Order money query returned no row");
    return {
      depositPaid: Number(money.amount_paid),
      fullPrice: Number(money.full_price),
      reservationSubtotal: Number(money.reservation_subtotal),
    };
  });

const orderSummaryPart = (
  attendeeId: number,
  orderLines: PagePart<OrderLine[]>,
): PagePart<OrderSummary> =>
  combinePageParts(
    {
      lines: orderLines,
      money: orderMoneyPart(attendeeId),
    },
    ({ lines, money }) => ({
      ...money,
      lines,
      totalQuantity: sumOf((line: OrderLine) => line.quantity)(lines),
    }),
  );

/** The customer page already holds the booked lines and their listing names. */
export const attendeeOrderSummaryPart = ({
  attendee,
  bookedListings,
  existing,
}: AttendeeCoreBundle) => {
  const lines = mapNotNullish(({ booking }: ExistingLine) => {
    if (booking.quantity === 0) return null;
    const listing = requiredMapValue(bookedListings, booking.listing_id);
    return orderLine(booking, listing.name);
  })(existing);
  return orderSummaryPart(attendee.id, knownPart(lines));
};

export const storedOrderSummaryPart = (attendeeId: number) => {
  const lines = projectPageRows(
    attendeeOrderLinesStatement(attendeeId),
    mapParallel(orderLineFromRow),
  );
  return orderSummaryPart(attendeeId, lines);
};

/** Result of attempting to settle a balance. */
export type SettleBalanceResult =
  | { settled: true }
  | {
      settled: false;
      reason: "not_found" | "nothing_owed" | "amount_mismatch";
    };

/**
 * The settle only clears the receivable. A booking row's amount paid projects
 * from its ledger sale leg, and the checkout posts its own payment leg.
 *
 * Every write checks that the projected balance still equals `expectedAmount`.
 * A balance the owner edited, or one a stale checkout already settled, is
 * refused instead of cleared for the wrong figure.
 *
 * `extraStatements` commit in the SAME transaction, so a crash cannot leave a
 * paid-but-unfinalized row. Each must carry its own balance guard.
 */
export const settleAttendeeBalance = async (
  attendeeId: number,
  expectedAmount: number,
  settle: { id: string; occurredAt: string },
  extraStatements: SqlStatement[] = [],
): Promise<SettleBalanceResult> => {
  const state = await getAttendeeBalanceState(attendeeId);
  if (!state) return { reason: "not_found", settled: false };
  if (state.remainingBalance <= 0) {
    return { reason: "nothing_owed", settled: false };
  }

  const paid = await requirePaidDefaultStatus();
  // The attendee's outstanding balance, projected from the ledger, used as an
  // atomic guard: both writes below fire only while they still owe exactly
  // `expectedAmount`. A concurrent settle whose payment leg already landed sees
  // owed = 0 and no-ops, so the balance settles exactly once — no stored column.
  const owed = attendeeOwedSubquery(String(attendeeId));
  /** The test that keeps this attendee while they still owe `expectedAmount`,
   *  and while each of `also` holds. */
  const whileOwed =
    (...also: ((attendee: Node<"attendees">) => Condition)[]) =>
    (attendee: Node<"attendees">) => [
      equal(attendee.id, attendeeId),
      ...also.map((test) => test(attendee)),
      equal(owed, expectedAmount),
    ];
  const [verdict] = await executeBatchWithResults([
    // Verdict (first statement): a harmless self-update while they still owe
    // the expected amount. A mismatched or already-settled balance matches 0
    // rows.
    update(tables.attendees, (attendee) => ({
      statusId: attendee.statusId,
    })).where(whileOwed()),
    // Lifecycle move: only reservations advance to the paid default. Other
    // statuses are operator-owned and stay put once their balance is cleared.
    update(tables.attendees, { statusId: paid.id }).where(
      whileOwed((attendee) =>
        inQuery(
          attendee.statusId,
          from(tables.attendee_statuses)
            .where({ isReservation: 1 })
            .values((status) => status.id),
        ),
      ),
    ),
    ...extraStatements,
    // An invoice bills this attendee's outstanding balance. Clearing that
    // balance closes the open invoice in the same transaction.
    markOpenInvoicesPaidStatement(attendeeId, owed, expectedAmount),
    // The balance payment: world funds the attendee, zeroing what they owed.
    // INSERT OR IGNORE on a settle-stable reference plus the same owed guard
    // makes a retried/raced webhook a no-op. Runs after the status move so its
    // guard still sees the pre-payment balance.
    insertStatement(
      {
        amount: expectedAmount,
        destination: attendeeAccount(attendeeId),
        eventGroup: await balanceEventGroup(settle.id),
        kind: KIND.payment,
        occurredAt: settle.occurredAt,
        reference: await legReference(["balance", settle.id, KIND.payment]),
        source: WORLD,
      },
      nowIso(),
      sql`${owed} = ${expectedAmount}`,
    ),
  ]);

  // The self-update is the verdict. Zero rows means a concurrent or stale
  // callback changed the balance between our read and this write, or the amount
  // differs.
  if (verdict.rowsAffected === 0) {
    return { reason: "amount_mismatch", settled: false };
  }

  // The logged-activity / returned listing is the attendee's first real line.
  // A settle implies an owed balance and a sale leg on a quantity > 0 line. A
  // paid line cannot be marked no-quantity, so a real line normally exists. The
  // lookup stays nullable for a purely ledger-owed attendee with no booking row.
  const firstListing = await queryOne<{ listing_id: number }>(
    sql`SELECT listing_id FROM listing_attendees WHERE attendee_id = ${attendeeId} AND quantity > 0 ORDER BY id LIMIT 1`,
  );
  const listingId = firstListing ? firstListing.listing_id : null;

  await logActivity(
    `Reservation balance paid: ${formatCurrency(expectedAmount)}`,
    listingId,
    attendeeId,
  );

  return { settled: true };
};
