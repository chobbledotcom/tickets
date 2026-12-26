import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { liveTicketLine } from "#db/attendees/ticket-lines.ts";
import {
  among,
  and,
  atMost,
  equal,
  greaterThan,
  lessThan,
  not,
  or,
  plus,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { lostQuantity, outQuantity } from "#db/stock/on-hand.ts";
import { allocationOwners, peakQuantity } from "#db/stock/reservations.ts";
import { ACTIVE_ALLOCATION_STATUSES } from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type Allocation = Node<"stock_allocations">;

/** A late return blocks new claims but does not invalidate a later promise. */
const hasValidOwners = (allocation: Allocation, today: DateString) => {
  const day = valued<string>(
    sql`CASE WHEN ${allocation.status} = 'checked_out' THEN ${today}
        ELSE MAX(COALESCE(${allocation.firstDay}, ${today}), ${today}) END`,
  );
  const peak = peakQuantity(allocation.stockItemId, day, allocation.lastDay, {
    ignoreOverdue: true,
  });
  const out = outQuantity(allocation.stockItemId);
  const lost = lostQuantity(allocation.stockItemId);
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
            and(
              equal(stockItem.trackingMode, "bulk"),
              not(greaterThan(peak, plus(stockItem.quantity, lost))),
            ),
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
              equal(status, "checked_out"),
              equal(stockItem.status, "available"),
              equal(stockItem.trackingMode, "bulk"),
              atMost(out, stockItem.quantity),
            ),
            and(
              equal(stockItem.status, "checked_out"),
              equal(stockItem.trackingMode, UNIT_TRACKING_MODE),
              equal(out, 1),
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
