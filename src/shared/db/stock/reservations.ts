import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import {
  and,
  atMost,
  type Counted,
  type Expr,
  equal,
  greaterThan,
  not,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Selection } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { type RowsStatement, sql, typedSql } from "#db/sql.ts";
import { heldUnits, liveHoldRows } from "#db/stock/hold-reads.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StockWindow } from "#shared/stock/booking-availability.ts";
import type { StockPeak } from "#shared/stock/holds.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const activeStockBooking = (line: Node<"listing_attendees">) => {
  const refunded = refundedForBooking(refundedRowOf(line));
  return and(greaterThan(line.quantity, 0), not(refunded));
};

export const activeStockOrders = () =>
  from(tables.listing_attendees, { attendee: {}, listing: {} })
    .where(activeStockBooking)
    .where((line) => equal(line.attendee.kind, ATTENDEE_KIND));

export const reserved = { status: STOCK_ALLOCATION_MACHINE.start };
export const allocationOwners = {
  listingAttendee: { attendee: {}, listing: {} },
};
export const reservedUnits = () =>
  from(tables.stock_allocations).where(reserved);
export const itemReservations = (stockItemId: number | Expr<number>) =>
  reservedUnits().where({ stockItemId });

/** Each start adds stock before any end on the same day takes stock away.
 * The zero row covers an empty calendar. The first day wins a tie. */
export const stockPeak = (
  stockItemId: number | Expr<number>,
  day: DateString | Expr<string>,
  lastDay: DateString | Expr<string | null> | null,
  replacedHoldId?: number,
): RowsStatement<StockPeak> =>
  typedSql(sql`WITH claims(first_day, last_day, quantity) AS (
    SELECT first_day, last_day, quantity FROM stock_allocations AS reservation
    WHERE reservation.stock_item_id = ${stockItemId}
      AND reservation.status = ${reserved.status}
      AND (last_day IS NULL OR last_day >= ${day})
      AND (first_day IS NULL OR ${lastDay} IS NULL OR first_day <= ${lastDay})
    UNION ALL
    SELECT first_day, last_day, quantity FROM stock_holds AS hold
    WHERE hold.stock_item_id = ${stockItemId} AND hold.outcome = 'open'
      ${replacedHoldId === undefined ? sql`` : sql`AND hold.id <> ${replacedHoldId}`}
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
  itemStatus: row.stockItem.status,
  poolId: row.stockItem.poolId,
});

export const bookingClaims = claims(coverageFields);
export const bookingReservations = labelledClaims((row) => ({
  ...coverageFields(row),
  revision: row.revision,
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
    const peak = peakQuantity(item.id, day, lastDay, replacedHoldId);
    return {
      held: holds.where({ stockItemId: item.id }).aggregate(heldUnits),
      occupied: lastDay === null ? peakQuantity(item.id, day, day) : peak,
      peak,
      quantity: item.quantity,
      revision: item.revision,
      status: item.status,
      trackingMode: item.trackingMode,
    };
  };
};
