/** Stock checks for edits to items, bookings and listings. */

import { pick } from "@std/collections/pick";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import {
  bookingRowDelete,
  inBookingSlot,
  repointMergedBookingRows,
} from "#db/attendees/booking-rows.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { resultRows, type TxScope } from "#db/client.ts";
import { readBatchOn } from "#db/read.ts";
import { records } from "#db/record-table.ts";
import {
  among,
  and,
  atLeast,
  type Condition,
  type Expr,
  equal,
  greaterThan,
  inQuery,
  lessThan,
  not,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Where } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { firstRowOn } from "#db/stock/tx-writes.ts";
import { deleteFrom } from "#db/write.ts";
import { byId } from "#fp";
import { t } from "#i18n";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import {
  type ActiveAllocationInterval,
  checkedOutQuantityOf,
  groupAllocationsByItem,
  peakOverlappingQuantity,
  type StockBookingDates,
} from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import { listingEditShiftsBookingDates } from "#shared/stock/listing-schedule.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  type StockAllocationStatus,
} from "#shared/stock/machines.ts";
import type { DateString } from "#shared/validation/date-string.ts";

/** One active allocation row loaded with its booking's effective date window. */
export type ActiveAllocationWithWindow = ActiveAllocationInterval & {
  readonly id: number;
};

type ActiveAllocationWindowRow = StockBookingDates & {
  readonly id: number;
  readonly quantity: number;
  readonly status: StockAllocationStatus;
  readonly stockItemId: number;
};

/** Select booking date window and allocation fields without `id`. */
export const allocationWindowColumns = (
  alloc: Node<
    "stock_allocations",
    { listingAttendee: { listing: Record<never, never> } }
  >,
) => ({
  endAt: alloc.listingAttendee.endAt,
  listingDate: alloc.listingAttendee.listing.date,
  quantity: alloc.quantity,
  startAt: alloc.listingAttendee.startAt,
  status: alloc.status,
});

/** Select the shared allocation + booking date window fields on a joined node. */
export const allocationWindowSelect = (
  alloc: Parameters<typeof allocationWindowColumns>[0],
) => ({
  ...allocationWindowColumns(alloc),
  id: alloc.id,
});

export const activeAllocation = (alloc: Node<"stock_allocations">) =>
  among(alloc.status, ACTIVE_ALLOCATION_STATUSES);

export const activeAllocationRowsQuery = () =>
  from(tables.stock_allocations).where(activeAllocation);

/** Half-open calendar day bounds `[minStart, maxEndExclusive)` for SQL pre-filtering. */
export type BookingDateBounds = {
  readonly maxEndExclusive: DateString;
  readonly minStart: DateString;
};

/** SQL predicate for a dated booking row overlapping `[minStart, maxEndExclusive)`. */
export const dailyBookingOverlapsRange = (
  line: {
    readonly endAt: Expr<string | null>;
    readonly startAt: Expr<string | null>;
  },
  bounds: BookingDateBounds,
) =>
  and(
    lessThan(line.startAt, `${bounds.maxEndExclusive}T00:00:00Z`),
    or(
      and(
        equal(line.endAt, null),
        atLeast(line.startAt, `${bounds.minStart}T00:00:00Z`),
      ),
      greaterThan(line.endAt, `${bounds.minStart}T00:00:00Z`),
    ),
  );

/** Query active allocations with their booking window date columns, optionally
 *  scoped to `itemIds` and/or daily booking date `bounds`. */
export const activeAllocationsWithWindowsQuery = (
  itemIds?: readonly number[],
  bounds?: BookingDateBounds,
) =>
  from(tables.stock_allocations, { listingAttendee: { listing: {} } })
    .where((alloc): readonly Condition[] => [
      itemIds === undefined || among(alloc.stockItemId, itemIds),
      bounds === undefined ||
        or(
          equal(alloc.listingAttendee.startAt, null),
          dailyBookingOverlapsRange(alloc.listingAttendee, bounds),
        ),
      activeAllocation(alloc),
    ])
    .select((alloc) => ({
      ...allocationWindowSelect(alloc),
      stockItemId: alloc.stockItemId,
    }));

/** Shared base columns picked on `stock_allocations` reads and transitions. */
export const ALLOCATION_ROW_COLS = [
  "id",
  "quantity",
  "revision",
  "status",
  "stockItemId",
] as const;

/** Shared booking-line projection columns joined with `listings`. */
export const bookingLineBaseSelect = (
  line: Node<"listing_attendees", { listing: Record<never, never> }>,
) => ({
  ...pick(line, ["endAt", "id", "listingId", "quantity", "startAt"]),
  listingDate: line.listing.date,
  listingName: line.listing.name,
});

export const customerBookingRows = () =>
  from(tables.listing_attendees, { attendee: {}, listing: {} }).where((line) =>
    equal(line.attendee.kind, ATTENDEE_KIND),
  );

export const customerBookingFields = (
  line: Parameters<typeof bookingLineBaseSelect>[0],
) => ({ ...bookingLineBaseSelect(line), attendeeId: line.attendeeId });

/** Resolve booking date windows onto active allocation rows and group by item. */
export const groupActiveAllocationsByItem = (
  rows: readonly ActiveAllocationWindowRow[],
  timezone: string,
): ReadonlyMap<number, readonly ActiveAllocationWithWindow[]> =>
  groupAllocationsByItem(rows, timezone);

/** An edit must cover both the peak demand and all units out now. */
export const itemAllocationFactsFromRows = (
  rows: readonly ActiveAllocationWindowRow[],
  stockItemId: number,
  timezone: string,
) => {
  const active =
    groupActiveAllocationsByItem(rows, timezone).get(stockItemId) ?? [];
  const peak = peakOverlappingQuantity(active, null).peak;
  const checkedOutQuantity = checkedOutQuantityOf(active);
  return {
    activeAllocationCount: active.length,
    checkedOutQuantity,
    peakAllocatedQuantity: Math.max(checkedOutQuantity, peak),
  };
};

/** Whether a booking row currently holds an active stock allocation. */
export const holdsActiveAllocations = (
  line: Node<"listing_attendees">,
): Expr<boolean> =>
  from(tables.stock_allocations)
    .where((alloc) => [
      equal(alloc.listingAttendeeId, line.id),
      activeAllocation(alloc),
    ])
    .exists();

const clearTerminalAllocations = (
  where: Where<Node<"listing_attendees">>,
): SqlStatement => {
  const ids = from(tables.listing_attendees)
    .where(where)
    .values((line) => line.id);
  return deleteFrom(tables.stock_allocations).where((alloc) => [
    inQuery(alloc.listingAttendeeId, ids),
    not(activeAllocation(alloc)),
  ]);
};

/** Clear terminal allocations on one booking slot, then delete the slot row. */
export const deleteBookingRowWithTerminalAllocations = (
  attendeeId: number,
  booking: ListingAttendeeRow,
): readonly SqlStatement[] => [
  clearTerminalAllocations(inBookingSlot(attendeeId, booking)),
  bookingRowDelete(attendeeId, booking),
];

export const deleteAllocationsForListingStatement = (
  listingId: number,
): SqlStatement => clearTerminalAllocations({ listingId });

const activeAllocationProbe = (
  matches: (line: Node<"listing_attendees">) => Condition,
): SqlStatement =>
  from(tables.stock_allocations, { listingAttendee: {} })
    .where((alloc) => [activeAllocation(alloc), matches(alloc.listingAttendee)])
    .probe();

export const attendeeActiveAllocationsStatement = (
  attendeeIds: readonly number[],
): SqlStatement =>
  activeAllocationProbe((line) => among(line.attendeeId, attendeeIds));

export const listingActiveAllocationsProbe = (
  listingId: number,
): SqlStatement =>
  activeAllocationProbe((line) => equal(line.listingId, listingId));

/** Probe whether a listing currently has any active stock allocation on its
 *  bookings inside `tx` (guards listing delete and schedule edits). */
export const listingHasActiveAllocationsOn = async (
  tx: TxScope,
  listingId: number,
): Promise<boolean> => {
  const rows = resultRows(
    await tx.execute(listingActiveAllocationsProbe(listingId)),
  );
  return rows.length > 0;
};

/** Refuse a listing edit that shifts existing booking dates while active stock
 *  is assigned to bookings on that listing. */
export const listingStockEditRefusalTx = async (
  tx: TxScope,
  check: {
    readonly input: ListingInput;
    readonly listingId: number;
    readonly movingUndated: boolean;
  },
): Promise<string | null> => {
  const stored = requireValue(
    await firstRowOn(
      tx,
      records.listings
        .byId(check.listingId)
        .pick("customisableDays", "date", "durationDays", "listingType"),
    ),
    `Listing not found: ${check.listingId}`,
  );
  if (
    !listingEditShiftsBookingDates(
      stored,
      check.input,
      check.movingUndated,
      settingsRead.timezone,
    )
  ) {
    return null;
  }
  return (await listingHasActiveAllocationsOn(tx, check.listingId))
    ? t("error.listing_date_has_stock_allocations")
    : null;
};

/** Repoint terminal stock allocations from copied source booking rows onto the
 *  newly inserted target booking rows during attendee merge. */
export const repointMergedAllocations = repointMergedBookingRows(() => [
  sql`UPDATE stock_allocations AS allocation
      SET listing_attendee_id = target_line.id`,
  sql`allocation.listing_attendee_id = source_line.id`,
]);

export const itemActiveAllocationRowsQuery = (stockItemId: number) =>
  activeAllocationRowsQuery().where({ stockItemId });

export const itemAllocationStatusesQuery = (stockItemId: number) =>
  itemActiveAllocationRowsQuery(stockItemId)
    .groupBy((row) => [row.status])
    .pick("status");

/** Live item fields needed during allocation creates and transitions. */
export type LiveAllocationItem = StockItemCoreFields & {
  readonly revision: number;
};

/** Transactional lookup maps of live items and their active allocations. */
export type AllocationLiveState = {
  readonly activeByItem: ReadonlyMap<
    number,
    readonly ActiveAllocationWithWindow[]
  >;
  readonly itemsById: ReadonlyMap<number, LiveAllocationItem>;
};

const allocationItemsQuery = (itemIds: readonly number[]) =>
  from(tables.stock_items)
    .where((item) => among(item.id, itemIds))
    .pick(
      "id",
      "name",
      "quantity",
      "revision",
      "sku",
      "status",
      "trackingMode",
    );

/** Read live items and their active allocations in one batched round trip. */
export const readAllocationLiveStateOn = async (
  tx: TxScope,
  itemIds: readonly number[],
  timezone: string,
): Promise<AllocationLiveState> => {
  const [itemRows, activeRows] = await readBatchOn(tx, [
    allocationItemsQuery(itemIds),
    activeAllocationsWithWindowsQuery(itemIds),
  ]);
  return {
    activeByItem: groupActiveAllocationsByItem(activeRows, timezone),
    itemsById: byId(itemRows),
  };
};
