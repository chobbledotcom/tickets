import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import {
  among,
  and,
  equal,
  greaterThan,
  lessThan,
  not,
  or,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { activeStockBooking, peakQuantity } from "#db/stock/reservations.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type Allocation = Node<"stock_allocations">;

/** Cancelled rows still need their owners. Only live days consume stock. */
const hasValidOwners = (allocation: Allocation, today: DateString) => {
  const day = valued<string>(
    sql`MAX(COALESCE(${allocation.firstDay}, ${today}), ${today})`,
  );
  const peak = peakQuantity(allocation.stockItemId, day, allocation.lastDay);
  return from(tables.stock_allocations, {
    listingAttendee: { attendee: {}, listing: {} },
    stockItem: {},
  })
    .as("linkedReservation")
    .where(({ id, listingAttendee: line, status, stockItem }) => [
      equal(id, allocation.id),
      equal(line.attendee.kind, ATTENDEE_KIND),
      or(
        equal(status, "cancelled"),
        and(
          activeStockBooking(line),
          or(
            lessThan(allocation.lastDay, today),
            not(greaterThan(peak, stockItem.quantity)),
          ),
          among(stockItem.status, [
            "available",
            "damaged",
            "maintenance",
            "missing",
          ]),
        ),
      ),
    ])
    .exists();
};

export const invalidAllocations = (limit: number, today: DateString) =>
  from(tables.stock_allocations)
    .where((row) => not(hasValidOwners(row, today)))
    .sortedBy("id")
    .limit(limit)
    .pick("id");
