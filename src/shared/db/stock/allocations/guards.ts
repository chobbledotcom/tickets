/** Stock checks for edits to items, bookings and listings. */

import { pick } from "@std/collections/pick";
import {
  type BookingTest,
  bookingRowDelete,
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
  equalIf,
  greaterThan,
  inQuery,
  lessThan,
  literal,
  not,
  or,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Column, Node, Query, Where } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type SqlStatement, sql } from "#db/sql.ts";
import { activeAllocation } from "#db/stock/allocations/on-hand.ts";
import { firstRowOn } from "#db/stock/tx-writes.ts";
import { deleteFrom } from "#db/write.ts";
import { byId } from "#fp";
import { t } from "#i18n";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { requireValue } from "#shared/required-value.ts";
import { getCachedSession } from "#shared/session-context.ts";
import { peakOverlappingQuantity } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type ActiveAllocationInterval,
  checkedOutQuantityOf,
  groupAllocationsByItem,
  type StockBookingDates,
  withBookingWindows,
} from "#shared/stock/allocations/rules.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import { listingEditShiftsBookingDates } from "#shared/stock/forecast/listing-schedule.ts";
import type { StockAllocationStatus } from "#shared/stock/machines.ts";
import { todayDateInTz } from "#shared/timezone.ts";
import type { DateString } from "#shared/validation/date-string.ts";

type ActiveAllocationWindowRow = StockBookingDates & {
  readonly id: number;
  readonly quantity: number;
  readonly status: StockAllocationStatus;
  readonly stockItemId: number;
};

/** Left-join `listings` only when the booking has no daily `start_at`, so
 *  daily bookings skip decrypting encrypted `listings.date` values. */
export const withStandardListingDate = <
  Root extends { readonly listingAttendee: Node<"listing_attendees"> },
  First,
>(
  read: Query<Root, First>,
) =>
  read.leftJoin("listing", tables.listings, (row) =>
    and(
      equal(row.listingAttendee.listingId, row.listing.id),
      equal(row.listingAttendee.startAt, null),
    ),
  );

/** Select booking date window and allocation fields without `id`. */
export const allocationWindowColumns = (
  alloc: Node<"stock_allocations", { listingAttendee: Record<never, never> }>,
  listingDate: Column<string | null, string | null>,
) => ({
  endAt: alloc.listingAttendee.endAt,
  listingDate,
  quantity: alloc.quantity,
  startAt: alloc.listingAttendee.startAt,
  status: alloc.status,
  stockItemId: alloc.stockItemId,
});

/** Select the shared allocation + booking date window fields on a joined node. */
export const allocationWindowSelect = (
  alloc: Parameters<typeof allocationWindowColumns>[0],
  listingDate: Column<string | null, string | null>,
) => ({
  ...allocationWindowColumns(alloc, listingDate),
  id: alloc.id,
});

export const activeAllocationRowsQuery = () =>
  from(tables.stock_allocations).where(activeAllocation);

/** Role-aware refusal wording when a stock guard blocks an action. While
 *  Warehouse is off, owners learn how to restore access and other roles get a
 *  neutral refusal with zero hidden warehouse details. */
export const stockGuardMessage = (visibleMessage: string): string => {
  if (settingsRead.features.warehouse) return visibleMessage;
  return getCachedSession()?.adminLevel === "owner"
    ? t("error.stock_allocated_warehouse_off_owner")
    : t("error.stock_allocated_restricted");
};

/** Query allocations whose `idempotency_key` matches a SQLite `GLOB` pattern. */
export const allocationsByKeyGlobQuery = (
  pattern: string,
  listingAttendeeId?: number,
) =>
  from(tables.stock_allocations)
    .where((row) => [
      equalIf(row.listingAttendeeId, listingAttendeeId),
      valued<boolean>(sql`${row.idempotencyKey} GLOB ${pattern}`),
    ])
    .sortedBy("id")
    .everyColumn();

/** Read allocations whose `idempotency_key` matches a SQLite `GLOB` pattern. */
export const allocationsByKeyGlobOn = async (
  tx: TxScope,
  pattern: string,
  listingAttendeeId?: number,
) =>
  resultRows(
    await tx.execute(allocationsByKeyGlobQuery(pattern, listingAttendeeId)),
  );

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

/** Query active allocations with their booking window date columns, scoped to
 *  `itemIds` and optionally daily booking date `bounds`. */
export const activeAllocationsWithWindowsQuery = (
  itemIds: readonly number[],
  bounds?: BookingDateBounds,
) =>
  withStandardListingDate(
    from(tables.stock_allocations, { listingAttendee: {} }),
  )
    .where((alloc): readonly Condition[] => [
      among(alloc.stockItemId, itemIds),
      bounds === undefined ||
        or(
          equal(alloc.status, literal("checked_out")),
          equal(alloc.listingAttendee.startAt, null),
          dailyBookingOverlapsRange(alloc.listingAttendee, bounds),
        ),
      activeAllocation(alloc),
    ])
    .select((alloc) => allocationWindowSelect(alloc, alloc.listing.date));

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

/** An edit must cover both the peak demand and all units out now. */
export const itemAllocationFactsFromRows = (
  rows: readonly ActiveAllocationWindowRow[],
  timezone: string,
) => {
  const active = withBookingWindows(rows, timezone);
  const peak = peakOverlappingQuantity(
    active,
    null,
    todayDateInTz(timezone),
  ).peak;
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

/** Clear terminal allocations on one matched booking row, then delete the row. */
export const deleteBookingRowWithTerminalAllocations = (
  where: BookingTest,
): readonly SqlStatement[] => [
  clearTerminalAllocations(where),
  bookingRowDelete(where),
];

export const deleteAllocationsForListingStatement = (
  listingId: number,
): SqlStatement => clearTerminalAllocations({ listingId });

const activeAllocationProbe = (
  matches: (line: Node<"listing_attendees">) => Condition,
): SqlStatement =>
  from(tables.listing_attendees)
    .where((line) => [matches(line), holdsActiveAllocations(line)])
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
const listingHasActiveAllocationsOn = async (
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
    ? stockGuardMessage(t("error.listing_date_has_stock_allocations"))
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

/** Active allocation rows belonging to any item in `itemIds`. */
export const activeAllocationsForItemsQuery = (itemIds: readonly number[]) =>
  activeAllocationRowsQuery().where((alloc) =>
    among(alloc.stockItemId, itemIds),
  );

/** Distinct item IDs that hold any active allocation across all dates. */
export const itemIdsWithActiveAllocationsQuery = (itemIds: readonly number[]) =>
  activeAllocationsForItemsQuery(itemIds)
    .groupBy((alloc) => [alloc.stockItemId])
    .pick("stockItemId");

/** Collect distinct `stockItemId`s from active-allocation rows or all-date probes. */
export const activeItemIdSet = (
  rows: readonly { readonly stockItemId: number }[],
): ReadonlySet<number> => new Set(rows.map((row) => row.stockItemId));

/** Live item fields needed during allocation creates and transitions. */
export type LiveAllocationItem = StockItemCoreFields & {
  readonly revision: number;
};

/** Transactional lookup maps of live items and their active allocations. */
export type AllocationLiveState = {
  readonly activeByItem: ReadonlyMap<
    number,
    readonly ActiveAllocationInterval[]
  >;
  readonly activeItemIds: ReadonlySet<number>;
  readonly itemsById: ReadonlyMap<number, LiveAllocationItem>;
};

/** Base query for stock items matched by ID set. */
export const stockItemsByIdsQuery = (itemIds: readonly number[]) =>
  from(tables.stock_items).where((item) => among(item.id, itemIds));

const allocationItemsQuery = (itemIds: readonly number[]) =>
  stockItemsByIdsQuery(itemIds).pick(
    "id",
    "name",
    "quantity",
    "revision",
    "sku",
    "status",
    "trackingMode",
  );

/** Read live items and their active allocations in one batched round trip.
 *  When date bounds restrict the active window read, also probe all-date
 *  existence so manual-hold checks never misread an out-of-range order hold. */
export const readAllocationLiveStateOn = async (
  tx: TxScope,
  itemIds: readonly number[],
  timezone: string,
  bounds?: BookingDateBounds,
): Promise<AllocationLiveState> => {
  const [itemRows, activeRows, activeIdRows] =
    bounds === undefined
      ? [
          ...(await readBatchOn(tx, [
            allocationItemsQuery(itemIds),
            activeAllocationsWithWindowsQuery(itemIds),
          ])),
          undefined,
        ]
      : await readBatchOn(tx, [
          allocationItemsQuery(itemIds),
          activeAllocationsWithWindowsQuery(itemIds, bounds),
          itemIdsWithActiveAllocationsQuery(itemIds),
        ]);
  const activeByItem = groupAllocationsByItem(activeRows, timezone);
  return {
    activeByItem,
    activeItemIds:
      activeIdRows === undefined
        ? new Set(activeByItem.keys())
        : activeItemIdSet(activeIdRows),
    itemsById: byId(itemRows),
  };
};
