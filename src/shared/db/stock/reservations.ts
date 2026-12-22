import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import {
  and,
  atLeast,
  atMost,
  type Condition,
  type Counted,
  type Expr,
  equal,
  greaterThan,
  lessThan,
  not,
  or,
  valued,
  when,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Selection } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, sql, sqlList, typedSql } from "#db/sql.ts";
import { heldUnits, liveHoldRows } from "#db/stock/hold-reads.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StockWindow } from "#shared/stock/booking-availability.ts";
import type { StockPeak } from "#shared/stock/holds.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  STOCK_ALLOCATION_MACHINE,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const activeStockBooking = (line: Node<"listing_attendees">) => {
  const refunded = refundedForBooking(refundedRowOf(line));
  return and(greaterThan(line.quantity, 0), not(refunded));
};

export const activeStockOrders = () =>
  from(tables.listing_attendees, { attendee: {}, listing: {} })
    .where(activeStockBooking)
    .where((line) => equal(line.attendee.kind, ATTENDEE_KIND));

export const reserved = { status: ACTIVE_ALLOCATION_STATUSES };
export const allocationOwners = {
  listingAttendee: { attendee: {}, listing: {} },
};
export const reservedUnits = () =>
  from(tables.stock_allocations).where(reserved);
export const itemReservations = (stockItemId: number | Expr<number>) =>
  reservedUnits().where({ stockItemId });
export const loansFor = (stockItemId: number | Expr<number>) =>
  from(tables.stock_allocations)
    .as("loan")
    .where({ status: "checked_out", stockItemId });

/** Each start adds stock before any end on the same day takes stock away.
 * The zero row covers an empty calendar. The first day wins a tie. */
export const stockPeak = (
  stockItemId: number | Expr<number>,
  day: DateString | Expr<string>,
  lastDay: DateString | Expr<string | null> | null,
  except?: { holdId?: number | undefined; checkoutId?: Expr<number> },
): RowsStatement<StockPeak> =>
  typedSql(sql`WITH claims(first_day, last_day, quantity) AS (
    SELECT first_day, last_day, quantity FROM stock_allocations AS reservation
    WHERE reservation.stock_item_id = ${stockItemId}
      AND reservation.status IN (${sqlList(reserved.status)})
      ${except?.checkoutId ? sql`AND reservation.id <> ${except.checkoutId}` : sql``}
      AND (last_day IS NULL OR last_day >= ${day})
      AND (first_day IS NULL OR ${lastDay} IS NULL OR first_day <= ${lastDay})
    UNION ALL
    SELECT first_day, last_day, quantity FROM stock_holds AS hold
    WHERE hold.stock_item_id = ${stockItemId} AND hold.outcome = 'open'
      ${except?.holdId === undefined ? sql`` : sql`AND hold.id <> ${except.holdId}`}
      AND last_day >= ${day} AND (${lastDay} IS NULL OR first_day <= ${lastDay})
  ), changes(day, phase, delta) AS (
    SELECT ${day}, 0, 0
    UNION ALL SELECT MAX(COALESCE(first_day, ${day}), ${day}), 0, quantity FROM claims
    UNION ALL SELECT last_day, 1, -quantity FROM claims WHERE last_day IS NOT NULL
  )
  SELECT day, SUM(delta) OVER (ORDER BY day, phase) AS quantity FROM changes
  ORDER BY quantity DESC, day LIMIT 1`);

export const readPeak = (rows: readonly StockPeak[]) =>
  requireValue(rows[0], "Missing stock peak");

export const peakQuantity = (...args: Parameters<typeof stockPeak>) =>
  valued<Counted>(sql`(SELECT quantity FROM (${stockPeak(...args)}))`);

type Reservation = Node<"stock_allocations", { stockItem: object }>;

/** Replace the promise with custody from today through the last day. */
export const canCheckOut = (row: Reservation) => {
  const day = todayDateInTz(settingsRead.timezone);
  const other = peakQuantity(row.stockItemId, day, row.lastDay, {
    checkoutId: row.id,
  });
  return and(
    equal(row.status, STOCK_ALLOCATION_MACHINE.start),
    equal(row.stockItem.trackingMode, UNIT_TRACKING_MODE),
    equal(row.stockItem.status, "available"),
    or(equal(row.lastDay, null), atLeast(row.lastDay, day)),
    equal(other, 0),
  );
};

/** Only the borrower and bookings after an on-time loan can count the unit. */
const statusForBooking = (
  item: Node<"stock_items">,
  day: DateString | Expr<DateString | null>,
  borrower: Condition = false,
) => {
  const dueBack = loansFor(item.id).where((loan) => [
    atLeast(loan.lastDay, todayDateInTz(settingsRead.timezone)),
    lessThan(loan.lastDay, day),
  ]);
  const usable = and(
    equal(item.status, "checked_out"),
    or(borrower, dueBack.exists()),
  );
  return when<StockItemStatus>([[usable, "available"]], item.status);
};

const claims =
  <Fields extends Selection>(fields: (row: Reservation) => Fields) =>
  (listingAttendeeId: number[]) =>
    from(tables.stock_allocations, { stockItem: {} })
      .where(reserved)
      .where({ listingAttendeeId })
      .sortedBy("id")
      .select((row) => ({
        bookingId: row.listingAttendeeId,
        quantity: row.quantity,
        stockItemId: row.stockItemId,
        ...fields(row),
      }));

const labelledClaims = <Fields extends Selection>(
  fields: (row: Reservation) => Fields,
) =>
  claims((row) => ({
    name: row.stockItem.name,
    sku: row.stockItem.sku,
    ...fields(row),
  }));

const coverageFields = (row: Reservation) => ({
  id: row.id,
  itemStatus: statusForBooking(
    row.stockItem,
    row.firstDay,
    equal(row.status, "checked_out"),
  ),
  poolId: row.stockItem.poolId,
});

export const bookingClaims = claims(coverageFields);
export const bookingReservations = labelledClaims((row) => ({
  ...coverageFields(row),
  canCheckOut: canCheckOut(row),
  itemRevision: row.stockItem.revision,
  lastDay: row.lastDay,
  locationId: row.stockItem.locationId,
  revision: row.revision,
  status: row.status,
  trackingMode: row.stockItem.trackingMode,
}));
export const customerReservations = labelledClaims((row) => ({
  lastDay: row.lastDay,
}));

/** An undated check shows today. A reservation needs all future days free. */
export const reservationFacts = (
  { day, lastDay }: StockWindow,
  replacedHoldId?: number,
) => {
  const holds = liveHoldRows(day).where((row) => atMost(row.firstDay, day));
  return (item: Node<"stock_items">) => {
    const peak = peakQuantity(item.id, day, lastDay, {
      holdId: replacedHoldId,
    });
    return {
      held: holds.where({ stockItemId: item.id }).aggregate(heldUnits),
      occupied: lastDay === null ? peakQuantity(item.id, day, day) : peak,
      peak,
      quantity: item.quantity,
      revision: item.revision,
      status: statusForBooking(item, day),
      trackingMode: item.trackingMode,
    };
  };
};
