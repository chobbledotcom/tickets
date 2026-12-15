/** Stock checks for edits to items, bookings and listings. */

import { pick } from "@std/collections/pick";
import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import {
  inBookingSlot,
  repointMergedBookingRows,
} from "#db/attendees/booking-rows.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { resultRows, type TxScope } from "#db/client.ts";
import { type RecordChanges, records, recordsOf } from "#db/record-table.ts";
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
import { type DecodedRowOf, tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, type SqlStatement, sql } from "#db/sql.ts";
import {
  firstRowOn,
  movementInsertStatement,
  recordMovement,
  sameRevisionAndStatus,
  writtenRowOn,
} from "#db/stock/revision-writes.ts";
import { deleteFrom } from "#db/write.ts";
import { byId, groupToMap } from "#fp";
import { t } from "#i18n";
import type { ListingInput } from "#shared/records/listing-fields.ts";
import { firstOf, requireValue } from "#shared/required-value.ts";
import {
  type ActiveAllocationInterval,
  bookingWindowOf,
  checkedOutQuantityOf,
  listingEditShiftsBookingDates,
  peakOverlappingQuantity,
  type StockBookingDates,
} from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import { type SavedMovement, statusChangeOf } from "#shared/stock/items.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  type StockAllocationStatus,
  type StockItemStatus,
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

const activeAllocation = (alloc: Node<"stock_allocations">) =>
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

/** An edit must cover both the peak demand and all units out now. */
export const itemAllocationFactsOn = async (
  tx: TxScope,
  stockItemId: number,
  timezone: string,
) => {
  const active =
    (await activeAllocationsForItemsOn(tx, [stockItemId], timezone)).get(
      stockItemId,
    ) ?? [];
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

/** One guarded returning statement paired with its row id for batch checks. */
export type BatchReturningWrite<Row> = {
  readonly id: number;
  readonly statement: RowsStatement<Row>;
};

/** Run guarded returning writes in one round-trip, checking every row landed. */
export const writtenBatchOn = async <Row>(
  tx: TxScope,
  entries: readonly BatchReturningWrite<Row>[],
): Promise<Row[]> => {
  if (entries.length === 0) return [];
  const results = await tx.batch(entries.map((entry) => entry.statement));
  return entries.map((entry, index) => {
    const [row] = firstOf(
      resultRows<Row>(
        requireValue(
          results[index],
          `Stock batch missing result for ${entry.id}`,
        ),
      ),
      `Stock row ${entry.id} left its transaction`,
    );
    return row;
  });
};

/** One guarded stock-item update to apply inside a single batch round-trip. */
export type GuardedStockItemUpdate = {
  readonly changes: RecordChanges<"stock_items">;
  readonly guard: (live: Node<"stock_items">) => Condition;
  readonly id: number;
};

/** Apply guarded stock-item updates in one round-trip, checking every row landed. */
export const updateStockItemsBatchOn = async (
  tx: TxScope,
  updates: readonly GuardedStockItemUpdate[],
): Promise<DecodedRowOf<"stock_items">[]> => {
  const itemRecords = recordsOf(tables.stock_items);
  return writtenBatchOn(
    tx,
    await Promise.all(
      updates.map(async ({ changes, guard, id }) => ({
        id,
        statement: await itemRecords.updateStatement(id, changes, guard),
      })),
    ),
  );
};

/** One planned unit status transition to apply inside a batched write. */
export type PlannedUnitStatusUpdate = {
  readonly item: Pick<LiveAllocationItem, "id" | "revision" | "status">;
  readonly nextStatus: StockItemStatus;
};

/** Update unit stock items in one round-trip and build their history inserts. */
export const updateUnitStatusesBatchOn = async (
  tx: TxScope,
  updates: readonly PlannedUnitStatusUpdate[],
  now: string,
): Promise<{
  readonly movements: readonly SqlStatement[];
  readonly rows: readonly DecodedRowOf<"stock_items">[];
}> => {
  const rows = await updateStockItemsBatchOn(
    tx,
    updates.map(({ item, nextStatus }) => ({
      changes: { revision: item.revision + 1, status: nextStatus },
      guard: sameRevisionAndStatus(item),
      id: item.id,
    })),
  );
  const movements = updates.map(({ item }, index) =>
    movementInsertStatement(
      requireValue(rows[index], `Missing updated stock item ${item.id}`),
      statusChangeOf({ status: item.status }),
      now,
    ),
  );
  return { movements, rows };
};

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
