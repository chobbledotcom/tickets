/** Stock checks for edits to items, bookings and listings. */

import { pick } from "@std/collections";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import {
  inBookingSlot,
  repointMergedBookingRows,
} from "#db/attendees/booking-rows.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { resultRows, type TxScope } from "#db/client.ts";
import { type RecordChanges, recordsOf } from "#db/record-table.ts";
import {
  among,
  type Condition,
  equal,
  inQuery,
  not,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, Where } from "#db/select/shape.ts";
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
import { deleteFrom } from "#db/write.ts";
import { byId, groupToMap } from "#fp";
import {
  type ActiveAllocationInterval,
  bookingWindowOf,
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

const activeAllocation = (alloc: Node<"stock_allocations">) =>
  among(alloc.status, ACTIVE_ALLOCATION_STATUSES);

export const activeAllocationRowsQuery = () =>
  from(tables.stock_allocations).where(activeAllocation);

/** Query active allocations with their booking window date columns, optionally
 *  scoped to `itemIds`. */
export const activeAllocationsWithWindowsQuery = (
  itemIds?: readonly number[],
) =>
  from(tables.stock_allocations, { listingAttendee: { listing: {} } })
    .where((alloc): readonly Condition[] => [
      itemIds === undefined || among(alloc.stockItemId, itemIds),
      activeAllocation(alloc),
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
  groupToMap(
    (row: ActiveAllocationWindowRow) => row.stockItemId,
    (row) => ({
      ...pick(row, ["id", "quantity", "status"]),
      window: bookingWindowOf(row, timezone),
    }),
  )(rows);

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
  const { checkedOutCount, checkedOutQuantity, reservedCount } =
    summarizeActiveAllocations(active);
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

export const clearTerminalAllocationsForBookingRow = (
  attendeeId: number,
  booking: ListingAttendeeRow,
): SqlStatement => clearTerminalAllocations(inBookingSlot(attendeeId, booking));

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

/** Repoint terminal stock allocations from copied source booking rows onto the
 *  newly inserted target booking rows during attendee merge. */
export const repointMergedAllocations = repointMergedBookingRows(() => [
  sql`UPDATE stock_allocations AS allocation
      SET listing_attendee_id = target_line.id`,
  sql`allocation.listing_attendee_id = source_line.id`,
]);

export const itemActiveAllocationRowsQuery = (stockItemId: number) =>
  activeAllocationRowsQuery().where({ stockItemId }).pick("quantity", "status");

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
  rows: readonly Pick<ActiveAllocationInterval, "quantity" | "status">[],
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
