import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { liveTicketLine } from "#db/attendees/ticket-lines.ts";
import {
  among,
  and,
  countAll,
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
import {
  allocationOwners,
  loansFor,
  peakQuantity,
} from "#db/stock/reservations.ts";
import { ACTIVE_ALLOCATION_STATUSES } from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type Allocation = Node<"stock_allocations">;

/** Closed rows keep their owners. Only live days consume stock. */
const hasValidOwners = (allocation: Allocation, today: DateString) => {
  const day = valued<string>(
    sql`MAX(COALESCE(${allocation.firstDay}, ${today}), ${today})`,
  );
  const peak = peakQuantity(allocation.stockItemId, day, allocation.lastDay);
  const loans = loansFor(allocation.stockItemId).aggregate(countAll);
  return from(tables.stock_allocations, {
    ...allocationOwners,
    stockItem: {},
  })
    .as("linkedReservation")
    .where(({ id, listingAttendee: line, status, stockItem }) => [
      equal(id, allocation.id),
      equal(line.attendee.kind, ATTENDEE_KIND),
      or(
        not(among(status, ACTIVE_ALLOCATION_STATUSES)),
        and(
          liveTicketLine(line),
          or(
            lessThan(allocation.lastDay, today),
            not(greaterThan(peak, stockItem.quantity)),
          ),
          or(
            and(
              equal(status, "reserved"),
              among(stockItem.status, [
                "available",
                "damaged",
                "maintenance",
                "missing",
              ]),
            ),
            and(
              equal(stockItem.status, "checked_out"),
              equal(stockItem.trackingMode, UNIT_TRACKING_MODE),
              equal(loans, 1),
            ),
          ),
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
