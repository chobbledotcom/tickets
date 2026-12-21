import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { columnsNamed } from "#db/picked-columns.ts";
import {
  and,
  atLeast,
  atMost,
  type Expr,
  equal,
  greaterThan,
  not,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { heldUnits, liveHoldRows } from "#db/stock/hold-reads.ts";
import type { StockWindow } from "#shared/stock/booking-availability.ts";
import { STOCK_ALLOCATION_MACHINE } from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const activeStockBooking = (line: Node<"listing_attendees">) => {
  const refunded = refundedForBooking(refundedRowOf(line));
  return and(greaterThan(line.quantity, 0), not(refunded));
};

export const activeStockOrders = () =>
  from(tables.listing_attendees, { attendee: {}, listing: {} })
    .where(activeStockBooking)
    .where((line) => equal(line.attendee.kind, ATTENDEE_KIND));

const reserved = { status: STOCK_ALLOCATION_MACHINE.start };
export const reservedUnits = () =>
  from(tables.stock_allocations).where(reserved);
export const itemReservations = (stockItemId: number | Expr<number>) =>
  reservedUnits().where({ stockItemId });

/** Both calendar bounds include the day itself. An undated claim has neither bound. */
export const reservationConflicts = (
  stockItemId: number | Expr<number>,
  firstDay: DateString,
  lastDay: DateString | null,
) =>
  itemReservations(stockItemId).where((row) => [
    or(
      equal(row.firstDay, null),
      and(
        atLeast(row.lastDay, firstDay),
        lastDay === null || atMost(row.firstDay, lastDay),
      ),
    ),
  ]);

const claims = () =>
  from(tables.stock_allocations, { stockItem: {} }).where(reserved);
const claimFields = columnsNamed(["id", "revision", "stockItemId"]);
export const bookingReservations = (listingAttendeeId: number[]) =>
  claims()
    .where({ listingAttendeeId })
    .sortedBy("id")
    .select((row) => ({
      ...claimFields(row),
      bookingId: row.listingAttendeeId,
      name: row.stockItem.name,
      sku: row.stockItem.sku,
    }));

export const eligibleUnit = (
  item: Node<"stock_items">,
  listingId: number | Expr<number>,
) => {
  const direct = from(tables.stock_item_listings).where({
    listingId,
    stockItemId: item.id,
  });
  const parts = from(tables.stock_item_accessories).where({
    parentItemId: item.id,
    requiredInKit: 1,
  });
  return and(
    equal(item.trackingMode, UNIT_TRACKING_MODE),
    direct.exists(),
    not(parts.exists()),
  );
};

/** An undated check shows today. A reservation needs all future days free. */
export const reservationFacts = (
  listingId: number,
  { day, lastDay }: StockWindow,
) => {
  const holds = liveHoldRows(day);
  return (item: Node<"stock_items">) => ({
    eligible: and(
      eligibleUnit(item, listingId),
      lastDay !== null ||
        not(reservationConflicts(item.id, day, null).exists()),
    ),
    held: holds.where({ stockItemId: item.id }).aggregate(heldUnits),
    reserved: reservationConflicts(item.id, day, lastDay ?? day).exists(),
    revision: item.revision,
    status: item.status,
  });
};
