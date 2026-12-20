import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import {
  among,
  and,
  atLeast,
  atMost,
  equal,
  not,
  notEqual,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { liveHoldRows } from "#db/stock/hold-reads.ts";
import {
  activeStockBooking,
  eligibleUnit,
  reservedUnits,
} from "#db/stock/reservations.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type Allocation = Node<"stock_allocations">;

/** Cancelled rows still need their owners, but not the old catalogue links. */
const hasValidOwners = (allocation: Allocation) =>
  from(tables.stock_allocations, {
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
          eligibleUnit(stockItem, line.listingId),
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

const overlaps =
  (row: Allocation) =>
  (other: Pick<Allocation, "stockItemId" | "firstDay" | "lastDay">) =>
    and(
      equal(row.stockItemId, other.stockItemId),
      or(
        equal(row.firstDay, null),
        equal(other.firstDay, null),
        and(
          atMost(row.firstDay, other.lastDay),
          atMost(other.firstDay, row.lastDay),
        ),
      ),
    );

/** Only live windows can conflict. A past booking can precede an undated one. */
export const invalidAllocations = (limit: number, today: DateString) => {
  const unexpired = (row: Allocation) =>
    or(equal(row.lastDay, null), atLeast(row.lastDay, today));
  const others = reservedUnits().as("otherReservation").where(unexpired);
  const holds = liveHoldRows(today);
  const conflicts = (row: Allocation) => {
    const sameDays = overlaps(row);
    const another = others.where((other) => [
      notEqual(row.id, other.id),
      sameDays(other),
    ]);
    return and(
      equal(row.status, "reserved"),
      unexpired(row),
      or(another.exists(), holds.where(sameDays).exists()),
    );
  };
  return from(tables.stock_allocations)
    .where((row) => or(not(hasValidOwners(row)), conflicts(row)))
    .sortedBy("id")
    .limit(limit)
    .pick("id");
};
