/**
 * Transactional allocation reads and cross-entity SQL guards shared across
 * stock items, attendees, attendee merge, and listings.
 */

import { pick } from "@std/collections";
import type {
  DesiredListingLine,
  ListingAttendeeRow,
} from "#db/attendee-types.ts";
import {
  bookingRowAbortGuard,
  bookingSlotWhere,
  inBookingSlot,
  repointMergedBookingRows,
} from "#db/attendees/booking-rows.ts";
import { dateToStartEnd } from "#db/attendees/capacity/range.ts";
import { queryAll, resultRows, type TxScope } from "#db/client.ts";
import { type RecordChanges, recordsOf } from "#db/record-table.ts";
import {
  among,
  and,
  type Condition,
  or,
  valued,
  whereTail,
} from "#db/select/expression.ts";
import { from, tableNode } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import {
  type RowsStatement,
  type SqlStatement,
  sql,
  sqlList,
} from "#db/sql.ts";
import {
  recordMovement,
  sameRevisionAndStatus,
  writtenRowOn,
} from "#db/stock/revision-writes.ts";
import { byId, requiredMapValue } from "#fp";
import {
  type ActiveAllocationInterval,
  bookingWindowOf,
  checkedOutQuantityOf,
  peakOverlappingQuantity,
} from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import { type SavedMovement, statusChangeOf } from "#shared/stock/items.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  type StockAllocationStatus,
  type StockItemStatus,
} from "#shared/stock/machines.ts";

/** One active allocation row loaded with its booking's effective date window. */
export type ActiveAllocationWithWindow = ActiveAllocationInterval & {
  readonly id: number;
};

/** Shared date-window and identity fields of a joined allocation row.
 *  @unread-fields dynamic-read: id is read via allocationActionsColumn. */
export type AllocationWindowFields = {
  readonly endAt: string | null;
  readonly id: number;
  readonly listingDate: string;
  readonly quantity: number;
  readonly startAt: string | null;
  readonly status: StockAllocationStatus;
};

/** Select the shared allocation + booking date window fields on a joined node. */
export const allocationWindowSelect = (
  alloc: Node<
    "stock_allocations",
    { listingAttendee: { listing: Record<never, never> } }
  >,
) => ({
  endAt: alloc.listingAttendee.endAt,
  id: alloc.id,
  listingDate: alloc.listingAttendee.listing.date,
  quantity: alloc.quantity,
  startAt: alloc.listingAttendee.startAt,
  status: alloc.status,
});

/** Base query scoped to active (`reserved` or `checked_out`) stock allocations. */
export const activeAllocationRowsQuery = () =>
  from(tables.stock_allocations).where((alloc) =>
    among(alloc.status, ACTIVE_ALLOCATION_STATUSES),
  );

/** Query active allocations with their booking window date columns, optionally
 *  scoped to `itemIds`. */
export const activeAllocationsWithWindowsQuery = (
  itemIds?: readonly number[],
) =>
  from(tables.stock_allocations, { listingAttendee: { listing: {} } })
    .where((alloc): readonly Condition[] => [
      itemIds === undefined || among(alloc.stockItemId, itemIds),
      among(alloc.status, ACTIVE_ALLOCATION_STATUSES),
    ])
    .select((alloc) => ({
      ...allocationWindowSelect(alloc),
      stockItemId: alloc.stockItemId,
    }));

type ActiveAllocationWindowRow = AllocationWindowFields & {
  readonly stockItemId: number;
};

/** Shared booking-line projection columns joined with `listings`. */
export const bookingLineBaseSelect = (
  line: Node<"listing_attendees", { listing: Record<never, never> }>,
) => ({
  ...pick(line, ["endAt", "id", "listingId", "quantity", "startAt"]),
  listingDate: line.listing.date,
  listingName: line.listing.name,
});

/** Resolve booking date windows onto active allocation rows and group by item. */
export const groupActiveAllocationsByItem = (
  rows: readonly ActiveAllocationWindowRow[],
  timezone: string,
): ReadonlyMap<number, readonly ActiveAllocationWithWindow[]> =>
  new Map(
    [...Map.groupBy(rows, (row) => row.stockItemId).entries()].map(
      ([itemId, group]) => [
        itemId,
        group.map((row) => ({
          ...pick(row, ["id", "quantity", "status"]),
          window: bookingWindowOf({
            ...pick(row, ["endAt", "listingDate", "startAt"]),
            timezone,
          }),
        })),
      ],
    ),
  );

const mapRowsForIdsOn = async <Row, Value>(
  tx: TxScope,
  ids: readonly number[],
  query: (ids: readonly number[]) => RowsStatement<Row>,
  collect: (rows: readonly Row[]) => ReadonlyMap<number, Value>,
): Promise<ReadonlyMap<number, Value>> =>
  collect(resultRows(await tx.execute(query(ids))));

/** Read all active allocations for `itemIds` on an open transaction, paired
 *  with each booking's effective date window. */
export const activeAllocationsForItemsOn = (
  tx: TxScope,
  itemIds: readonly number[],
  timezone: string,
): Promise<ReadonlyMap<number, readonly ActiveAllocationWithWindow[]>> =>
  mapRowsForIdsOn(
    tx,
    itemIds,
    (ids) => activeAllocationsWithWindowsQuery(ids),
    (rows) => groupActiveAllocationsByItem(rows, timezone),
  );

/** Live allocation summary facts for one stock item inside a transaction. */
export type ItemAllocationSummary = {
  readonly activeCount: number;
  readonly checkedOutCount: number;
  readonly peakAllocatedQuantity: number;
  readonly reservedCount: number;
};

/** Compute active allocation counts and global peak demand for one item on `tx`. */
export const itemAllocationFactsOn = async (
  tx: TxScope,
  stockItemId: number,
  timezone: string,
): Promise<ItemAllocationSummary> => {
  const active =
    (await activeAllocationsForItemsOn(tx, [stockItemId], timezone)).get(
      stockItemId,
    ) ?? [];
  const checkedOutCount = active.filter(
    (row) => row.status === "checked_out",
  ).length;
  const reservedCount = active.filter(
    (row) => row.status === "reserved",
  ).length;
  const checkedOutQuantity = checkedOutQuantityOf(active);
  const peak = peakOverlappingQuantity(active, null).peak;
  return {
    activeCount: active.length,
    checkedOutCount,
    peakAllocatedQuantity: Math.max(checkedOutQuantity, peak),
    reservedCount,
  };
};

/** Whether a `listingAttendee` row currently holds an active stock allocation. */
export const HOLDS_ACTIVE_ALLOCATIONS = valued<boolean>(
  sql`EXISTS (SELECT 1 FROM stock_allocations AS stockAllocation
    WHERE stockAllocation.listing_attendee_id = listingAttendee.id
      AND stockAllocation.status IN (${sqlList(ACTIVE_ALLOCATION_STATUSES)}))`,
);

/** Batch guard statement that aborts an attendee atomic edit when a targeted
 *  booking slot holds any active stock allocation. */
export const activeAllocationGuardForBooking = (
  attendeeId: number,
  booking: ListingAttendeeRow,
): SqlStatement =>
  bookingRowAbortGuard(attendeeId, booking, () => HOLDS_ACTIVE_ALLOCATIONS);

/** Delete terminal stock allocations on one booking slot right before the
 *  booking row itself is deleted. */
export const clearTerminalAllocationsForBookingRow = (
  attendeeId: number,
  booking: ListingAttendeeRow,
): SqlStatement =>
  sql`DELETE FROM stock_allocations
    WHERE listing_attendee_id IN (
      SELECT listingAttendee.id FROM listing_attendees AS listingAttendee${bookingSlotWhere(
        attendeeId,
        booking,
      )}
    )
    AND status NOT IN (${sqlList(ACTIVE_ALLOCATION_STATUSES)})`;

/** Existing bookings that an edit removes, zeroes, or moves to new dates.
 *  Each must fail while active stock stays assigned. */
export const stockGuardedBookingsForEdit = (
  desired: readonly DesiredListingLine[],
  existingByKey: ReadonlyMap<string, ListingAttendeeRow>,
  removed: readonly ListingAttendeeRow[],
): ListingAttendeeRow[] => {
  const changed = desired.flatMap((line): readonly ListingAttendeeRow[] => {
    if (!line.exists) return [];
    const existing = requiredMapValue(existingByKey, line.key);
    const { endAt, startAt } = dateToStartEnd(line.date, line.durationDays);
    return line.quantity === 0 ||
      existing.start_at !== startAt ||
      existing.end_at !== endAt
      ? [existing]
      : [];
  });
  return [...removed, ...changed];
};

/** Preflight read: listing ids among `bookings` that satisfy `predicate`. */
export const listingIdsForBookingsWhere =
  (predicate: Condition) =>
  async (
    attendeeId: number,
    bookings: readonly ListingAttendeeRow[],
  ): Promise<number[]> => {
    if (bookings.length === 0) return [];
    const row = tableNode(tables.listing_attendees, "listingAttendee");
    const rows = await queryAll<{ listing_id: number }>(
      sql`SELECT DISTINCT listingAttendee.listing_id
        FROM listing_attendees AS listingAttendee${whereTail([
          predicate,
          or(
            ...bookings.map((booking) =>
              and(...inBookingSlot(attendeeId, booking)(row)),
            ),
          ),
        ])}`,
    );
    return rows.map((found) => found.listing_id);
  };

/** Preflight read: listing ids among `bookings` that currently hold active
 *  stock allocations. */
export const allocatedListingIdsForBookings = listingIdsForBookingsWhere(
  HOLDS_ACTIVE_ALLOCATIONS,
);

/** Probe whether any of `attendeeIds` hold active stock allocations (used by
 *  `payment-admit-move.ts` to gate attendee delete and merge). */
export const attendeeActiveAllocationsStatement = (
  attendeeIds: readonly number[],
): SqlStatement =>
  sql`SELECT 1 AS has_active
        FROM stock_allocations AS stockAllocation
        INNER JOIN listing_attendees AS listingAttendee
          ON listingAttendee.id = stockAllocation.listing_attendee_id
       WHERE listingAttendee.attendee_id IN (${sqlList(attendeeIds)})
         AND stockAllocation.status IN (${sqlList(ACTIVE_ALLOCATION_STATUSES)})
       LIMIT 1`;

/** Probe statement checking whether `listingId` has any active stock allocation. */
export const listingActiveAllocationsProbe = (
  listingId: number,
): SqlStatement =>
  from(tables.stock_allocations, { listingAttendee: {} })
    .where((alloc) => [
      and(
        among(alloc.status, ACTIVE_ALLOCATION_STATUSES),
        valued<boolean>(sql`listingAttendee.listing_id = ${listingId}`),
      ),
    ])
    .probe();

/** Probe whether a listing currently has any active stock allocation on its
 *  bookings inside `tx` (guards listing delete and `listings.date` edits). */
export const listingHasActiveAllocationsOn = async (
  tx: TxScope,
  listingId: number,
): Promise<boolean> => {
  const rows = resultRows(
    await tx.execute(listingActiveAllocationsProbe(listingId)),
  );
  return rows.length > 0;
};

/** Delete terminal stock allocations of one listing's booking rows right before
 *  `deleteListing` removes those booking rows. */
export const deleteAllocationsForListingStatement = (
  listingId: number,
): SqlStatement =>
  sql`DELETE FROM stock_allocations
      WHERE listing_attendee_id IN (
        SELECT listingAttendee.id
          FROM listing_attendees AS listingAttendee
         WHERE listingAttendee.listing_id = ${listingId}
      )
      AND status NOT IN (${sqlList(ACTIVE_ALLOCATION_STATUSES)})`;

/** Repoint terminal stock allocations from copied source booking rows onto the
 *  newly inserted target booking rows during attendee merge. */
export const repointMergedAllocations = repointMergedBookingRows(() => [
  sql`UPDATE stock_allocations AS allocation
      SET listing_attendee_id = target_line.id`,
  sql`allocation.listing_attendee_id = source_line.id`,
]);

/** Counts of active allocations grouped by status (`reserved` vs `checked_out`)
 *  for one stock item on a read batch (used by scanner inspect & item page). */
export const itemActiveAllocationRowsQuery = (stockItemId: number) =>
  from(tables.stock_allocations)
    .where((alloc) => [
      among(alloc.status, ACTIVE_ALLOCATION_STATUSES),
      valued<boolean>(sql`stockAllocation.stock_item_id = ${stockItemId}`),
    ])
    .pick("quantity", "status");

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

/** Update one stock item row under a guard and append its movement row. */
export const commitStockItemMovementOn = async (
  tx: TxScope,
  id: number,
  changes: RecordChanges<"stock_items">,
  guard: (live: Node<"stock_items">) => Condition,
  movement: SavedMovement,
): Promise<DecodedRowOf<"stock_items">> => {
  const updated = await writtenRowOn(
    tx,
    await recordsOf(tables.stock_items).updateStatement(id, changes, guard),
    id,
  );
  await recordMovement(tx, updated, movement);
  return updated;
};

/** Move one stock item conditionally on its live status and revision, and
 *  append the matching `status_change` movement row in the same transaction. */
export const syncUnitItemStatusOn = (
  tx: TxScope,
  item: Pick<LiveAllocationItem, "id" | "revision" | "status">,
  nextStatus: StockItemStatus,
): Promise<DecodedRowOf<"stock_items">> =>
  commitStockItemMovementOn(
    tx,
    item.id,
    { revision: item.revision + 1, status: nextStatus },
    sameRevisionAndStatus(item),
    statusChangeOf({ status: item.status }),
  );

/** Read live item rows by ids on an open transaction. */
export const readAllocationItemsOn = (
  tx: TxScope,
  ids: readonly number[],
): Promise<ReadonlyMap<number, LiveAllocationItem>> =>
  mapRowsForIdsOn(
    tx,
    ids,
    (itemIds) =>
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
        ),
    byId,
  );

/** Summarise active allocation rows from `itemActiveAllocationRowsQuery`. */
export const summarizeActiveAllocations = (
  rows: readonly {
    readonly quantity: number;
    readonly status: StockAllocationStatus;
  }[],
): {
  readonly allocatedQuantity: number;
  readonly checkedOutCount: number;
  readonly checkedOutQuantity: number;
  readonly reservedCount: number;
} =>
  rows.reduce(
    (acc, row) => ({
      allocatedQuantity: acc.allocatedQuantity + row.quantity,
      checkedOutCount:
        acc.checkedOutCount + (row.status === "checked_out" ? 1 : 0),
      checkedOutQuantity:
        acc.checkedOutQuantity +
        (row.status === "checked_out" ? row.quantity : 0),
      reservedCount: acc.reservedCount + (row.status === "reserved" ? 1 : 0),
    }),
    {
      allocatedQuantity: 0,
      checkedOutCount: 0,
      checkedOutQuantity: 0,
      reservedCount: 0,
    },
  );
