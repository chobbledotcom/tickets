import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { liveTicketLine } from "#db/attendees/ticket-lines.ts";
import { columnsNamed } from "#db/picked-columns.ts";
import {
  among,
  and,
  atLeast,
  atMost,
  type Condition,
  type Counted,
  type Expr,
  equal,
  idAmong,
  lessThan,
  named,
  or,
  type SelectedIds,
  valued,
  when,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Query, Selection } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, sql, sqlList, typedSql } from "#db/sql.ts";
import { heldUnits, liveHoldRows } from "#db/stock/hold-reads.ts";
import { loansFor } from "#db/stock/on-hand.ts";
import { requireValue } from "#shared/required-value.ts";
import type { StockWindow } from "#shared/stock/booking-availability.ts";
import type { StockPeak } from "#shared/stock/holds.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  STOCK_ALLOCATION_MACHINE,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export const activeStockOrders = () =>
  from(tables.listing_attendees, { attendee: {}, listing: {} })
    .where(liveTicketLine)
    .where((line) => equal(line.attendee.kind, ATTENDEE_KIND));

export const reserved = { status: ACTIVE_ALLOCATION_STATUSES };
export const allocationOwners = {
  listingAttendee: { attendee: {}, listing: {} },
};
export const reservedUnits = () =>
  from(tables.stock_allocations).where(reserved);
export const itemReservations = (stockItemId: number | Expr<number>) =>
  reservedUnits().where({ stockItemId });

const today = () => todayDateInTz(settingsRead.timezone);

/** Each start adds stock before any end on the same day takes stock away.
 * The zero row covers an empty calendar. The first day wins a tie. */
export const stockPeak = (
  stockItemId: number | Expr<number>,
  day: DateString | Expr<string>,
  lastDay: DateString | Expr<string | null> | null,
  options?: {
    checkout?: Expr<boolean>;
    holdId?: number | undefined;
    ignoreOverdue?: boolean;
  },
): RowsStatement<StockPeak> =>
  typedSql(sql`WITH periods(first_day, last_day, quantity) AS (
    SELECT CASE WHEN status = 'checked_out' OR ${options?.checkout ?? false}
                THEN NULL ELSE first_day END,
           CASE WHEN status = 'checked_out' AND last_day < ${today()}
                     AND NOT ${Boolean(options?.ignoreOverdue)}
                THEN NULL ELSE last_day END, quantity
    FROM stock_allocations AS reservation
    WHERE reservation.stock_item_id = ${stockItemId}
      AND reservation.status IN (${sqlList(reserved.status)})
    UNION ALL
    SELECT first_day, last_day, quantity FROM stock_holds AS hold
    WHERE hold.stock_item_id = ${stockItemId} AND hold.outcome = 'open'
      ${options?.holdId === undefined ? sql`` : sql`AND hold.id <> ${options.holdId}`}
  ), claims AS (
    SELECT first_day, last_day, quantity FROM periods
    WHERE (last_day IS NULL OR last_day >= ${day})
      AND (first_day IS NULL OR ${lastDay} IS NULL OR first_day <= ${lastDay})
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

/** Each selected promise starts today, once, even if several share an item. */
export const canCheckOut = (row: Reservation, ids: readonly number[]) => {
  const day = today();
  const id = named<number>("reservation.id");
  const peak = peakQuantity(row.stockItemId, day, row.lastDay, {
    checkout: among(id, ids),
  });
  return and(
    equal(row.status, STOCK_ALLOCATION_MACHINE.start),
    equal(row.stockItem.status, "available"),
    or(equal(row.lastDay, null), atLeast(row.lastDay, day)),
    atMost(peak, row.stockItem.quantity),
  );
};

/** Only the borrower and bookings after an on-time loan can count the unit. */
const statusForBooking = (
  item: Node<"stock_items">,
  day: DateString | Expr<DateString | null>,
  borrower: Condition = false,
) => {
  const dueBack = loansFor(item.id).where((loan) => [
    atLeast(loan.lastDay, today()),
    lessThan(loan.lastDay, day),
  ]);
  const usable = and(
    equal(item.status, "checked_out"),
    or(borrower, dueBack.exists()),
  );
  return when<StockItemStatus>([[usable, "available"]], item.status);
};

const claimItems = from(tables.stock_allocations, { stockItem: {} });

const claims =
  <Row extends Reservation, Fields extends Selection>(
    source: Query<Row, Node<"stock_allocations">>,
    fields: (row: Row) => Fields,
  ) =>
  (listingAttendeeId: number[]) =>
    source
      .where(reserved)
      .where({ listingAttendeeId })
      .sortedBy("id")
      .select((row) => ({
        bookingId: row.listingAttendeeId,
        quantity: row.quantity,
        stockItemId: row.stockItemId,
        ...fields(row),
      }));

const label = (row: Reservation) => ({
  lastDay: row.lastDay,
  name: row.stockItem.name,
  sku: row.stockItem.sku,
});

const coverageFields = (row: Reservation) => ({
  id: row.id,
  itemStatus: statusForBooking(
    row.stockItem,
    row.firstDay,
    equal(row.status, "checked_out"),
  ),
  poolId: row.stockItem.poolId,
});

export const claimState = (row: Reservation) => ({
  revision: row.revision,
  status: row.status,
  trackingMode: row.stockItem.trackingMode,
});

const competingFields = columnsNamed([
  "firstDay",
  "id",
  "lastDay",
  "quantity",
  "status",
  "stockItemId",
]);

export const competingClaimsFor = (itemIds: SelectedIds) =>
  from(tables.stock_allocations, { listingAttendee: {} })
    .where(reserved)
    .where((row) => idAmong(row.stockItemId, itemIds))
    .select((row) => ({
      ...competingFields(row),
      attendeeId: row.listingAttendee.attendeeId,
    }));

export const bookingClaims = claims(claimItems, coverageFields);
export const customerReservations = claims(claimItems, label);
export const bookingReservations = claims(
  from(tables.stock_allocations, { stockItem: { location: {} } }),
  (row) => ({
    ...coverageFields(row),
    ...label(row),
    itemQuantity: row.stockItem.quantity,
    itemRevision: row.stockItem.revision,
    locationId: row.stockItem.locationId,
    locationPath: row.stockItem.location.path,
    rawItemStatus: row.stockItem.status,
    ...claimState(row),
  }),
);

/** An undated check shows today. A reservation needs all future days free. */
export const reservationFacts = (
  { day, lastDay }: StockWindow,
  replacedHoldId?: number,
) => {
  const holds = liveHoldRows(day).where((row) => atMost(row.firstDay, day));
  const now = today();
  const options = { holdId: replacedHoldId };
  return (item: Node<"stock_items">) => {
    const peak = peakQuantity(item.id, day, lastDay, options);
    return {
      checkoutPeak:
        day > now
          ? peakQuantity(item.id, now, lastDay, options)
          : valued<null>(sql`NULL`),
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
