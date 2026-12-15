/**
 * Read projections for stock allocations across Admin JSON API, attendee Stock
 * and Logistics tabs, attendee Overview, item Overview, and delivery run sheet.
 */

import { pick } from "@std/collections/pick";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
import { refundedForBooking, refundedRowOf } from "#db/attendees/select.ts";
import { queryOnePrimary } from "#db/client.ts";
import { readBatchPrimary, readRows } from "#db/read.ts";
import {
  type Condition,
  desc,
  type Expr,
  equal,
  equalIf,
  greaterThan,
  inQuery,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { NodeOf } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import { allKitLinksQuery } from "#db/stock/accessories.ts";
import {
  ALLOCATION_ROW_COLS,
  activeAllocationsWithWindowsQuery,
  allocationWindowSelect,
  type BookingDateBounds,
  bookingLineBaseSelect,
  customerBookingRows,
  groupActiveAllocationsByItem,
} from "#db/stock/allocation-guards.ts";
import type { StockAllocation } from "#db/stock/allocations.ts";
import { stockItemsWithLocationsQuery } from "#db/stock/listing-links.ts";
import { stockPoolsWhere } from "#db/stock/pools.ts";
import { findStockRow } from "#db/stock/revision-writes.ts";
import {
  byId,
  compact,
  isNotNullish,
  mapNotNullish,
  requiredMapValue,
  unique,
  uniqueBy,
} from "#fp";
import { sortedByString } from "#fp-strings";
import { intervalBounds } from "#shared/dates.ts";
import { requiredKitItemIds } from "#shared/stock/accessories.ts";
import {
  type BookingWindow,
  bookingWindowOf,
  peakOverlappingQuantity,
  type StockBookingDates,
} from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import {
  bookingRequirementsOf,
  creditBookingAllocations,
  parseResourceKey,
  type StockResourceSummary,
} from "#shared/stock/demand.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  isAllocationActive,
  isStockItemUsable,
  type StockAllocationStatus,
  type StockItemStatus,
} from "#shared/stock/machines.ts";

const allocTable = tables.stock_allocations;
const newestFirst = (alloc: { readonly id: Expr<number> }) => [desc(alloc.id)];

/** Read one stock allocation by id, or null when missing. */
export const getStockAllocation = findStockRow(allocTable);

type AllocationSummaryFields = {
  readonly id: number;
  readonly itemName: string;
  readonly quantity: number;
  readonly revision: number;
  readonly sku: string;
  readonly status: StockAllocationStatus;
  readonly stockItemId: number;
  readonly trackingMode: StockItemCoreFields["trackingMode"];
};

/** Minimal primary-read details rendered on the `mark_lost` confirmation page. */
export type StockAllocationConfirmView = AllocationSummaryFields & {
  readonly itemQuantity: number;
};

/** Read one stock allocation with its item's SKU, name, and stock quantity. */
export const getStockAllocationForConfirm = (
  id: number,
): Promise<StockAllocationConfirmView | null> =>
  queryOnePrimary(
    from(allocTable, { stockItem: {} })
      .where({ id })
      .select((alloc) => ({
        ...pick(alloc, ALLOCATION_ROW_COLS),
        itemName: alloc.stockItem.name,
        itemQuantity: alloc.stockItem.quantity,
        sku: alloc.stockItem.sku,
        trackingMode: alloc.stockItem.trackingMode,
      })),
  );

export type StockAllocationListFilters = {
  readonly attendeeId?: number | undefined;
  readonly listingAttendeeId?: number | undefined;
  readonly status?: StockAllocationStatus | undefined;
  readonly stockItemId?: number | undefined;
};

/** List up to 500 stock allocations matching optional filters (newest first). */
export const listStockAllocations = (
  filters: StockAllocationListFilters,
): Promise<StockAllocation[]> =>
  readRows(
    from(allocTable)
      .where((alloc): readonly Condition[] => [
        filters.attendeeId === undefined ||
          inQuery(
            alloc.listingAttendeeId,
            from(tables.listing_attendees)
              .where({ attendeeId: filters.attendeeId })
              .values((line) => line.id),
          ),
        equalIf(alloc.listingAttendeeId, filters.listingAttendeeId),
        equalIf(alloc.status, filters.status),
        equalIf(alloc.stockItemId, filters.stockItemId),
      ])
      .orderBy(newestFirst)
      .limit(500)
      .everyColumn(),
  );

const bookingAllocations = () =>
  from(allocTable, { listingAttendee: {}, stockItem: { location: {} } });

type BookingAllocationRead = ReturnType<typeof bookingAllocations>;

const bookingAllocationColumns = (alloc: NodeOf<BookingAllocationRead>) => ({
  ...pick(alloc, [
    "id",
    "listingAttendeeId",
    "quantity",
    "revision",
    "status",
    "stockItemId",
  ]),
  itemName: alloc.stockItem.name,
  itemStatus: alloc.stockItem.status,
  locationPath: alloc.stockItem.location.path,
  poolId: alloc.stockItem.poolId,
  sku: alloc.stockItem.sku,
  trackingMode: alloc.stockItem.trackingMode,
});

/** Attendee tabs and run sheets need no owner key.
 *  @unread-fields dynamic-read: allocatedBy keys and transition targets. */
export type ActiveBookingAllocation = AllocationSummaryFields & {
  readonly itemStatus: StockItemStatus;
  readonly listingAttendeeId: number;
  readonly locationPath: string;
  readonly poolId: number | null;
};

const attendeeAllocations = (attendeeId: number) =>
  bookingAllocations().where((alloc) =>
    equal(alloc.listingAttendee.attendeeId, attendeeId),
  );

const activeAllocationsQuery = (read: BookingAllocationRead) =>
  read
    .where({ status: ACTIVE_ALLOCATION_STATUSES })
    .sortedBy("id")
    .select(bookingAllocationColumns);

/** Read active allocations for one attendee when the warehouse feature is enabled. */
export const readAttendeeActiveAllocations = (
  attendeeId: number,
): Promise<ActiveBookingAllocation[]> =>
  settingsRead.features.warehouse
    ? readRows(activeAllocationsQuery(attendeeAllocations(attendeeId)))
    : Promise.resolve([]);

/** Active allocations for a specific list of `listing_attendees.id` rows on
 *  `/admin/deliveries`. Zero owner-key PII decrypted. */
export const activeAllocationsForBookingRowIds = async (
  listingAttendeeIds: readonly number[],
): Promise<ReadonlyMap<number, readonly ActiveBookingAllocation[]>> => {
  const rows = await readRows(
    activeAllocationsQuery(
      bookingAllocations().where({ listingAttendeeId: listingAttendeeIds }),
    ),
  );
  return Map.groupBy(rows, (row) => row.listingAttendeeId);
};

const itemAllocationColumns = (
  alloc: Parameters<typeof allocationWindowSelect>[0],
) => ({
  ...allocationWindowSelect(alloc),
  attendeeId: alloc.listingAttendee.attendeeId,
  listingName: alloc.listingAttendee.listing.name,
  revision: alloc.revision,
});

/** @unread-fields dynamic-read: allocationDateText and allocationActionsColumn. */
export type ItemAllocationView = StockBookingDates & {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly id: number;
  readonly listingName: string;
  readonly quantity: number;
  readonly revision: number;
  readonly status: StockAllocationStatus;
};

/** The item Overview shows the 50 most recent allocations. */
export const itemAllocationsQuery = (
  stockItemId: number,
): RowsStatement<Omit<ItemAllocationView, "attendeeName">> =>
  from(allocTable, { listingAttendee: { listing: {} } })
    .where({ stockItemId })
    .orderBy(newestFirst)
    .limit(50)
    .select(itemAllocationColumns);

/** Attach decrypted attendee name from a preloaded map onto one row. */
export const withAttendeeName =
  (names: ReadonlyMap<number, string>) =>
  <Row extends { readonly attendeeId: number }>(row: Row) => ({
    ...row,
    attendeeName: requiredMapValue(names, row.attendeeId),
  });

/** Decrypt each customer name once on the primary, after selecting visible rows. */
export const withAllocationAttendeeNames = async <
  Row extends { attendeeId: number },
>(
  rows: readonly Row[],
  privateKey: CryptoKey,
) => {
  const ids = unique(rows.map((row) => row.attendeeId));
  const names = await getAttendeeNamesByIds(ids, privateKey, { primary: true });
  return rows.map(withAttendeeName(names));
};

export type BookingPickerCandidate = Omit<StockItemCoreFields, "quantity"> & {
  readonly freeQuantity: number;
  readonly hasRequiredKit: boolean;
  readonly locationPath: string;
  readonly recommended: boolean;
};

export type BookingStockRequirement = StockResourceSummary & {
  readonly required: number;
};

export type AttendeeStockLineView = StockBookingDates & {
  readonly allocations: readonly ActiveBookingAllocation[];
  readonly candidates: readonly BookingPickerCandidate[];
  readonly endAgentName: string | null;
  readonly endDone: boolean;
  readonly endTime: string;
  readonly listingAttendeeId: number;
  readonly listingName: string;
  readonly quantity: number;
  readonly requirements: readonly BookingStockRequirement[];
  readonly startAgentName: string | null;
  readonly startDone: boolean;
  readonly startTime: string;
};

const bookingWindowKey = (window: BookingWindow): string =>
  window === null ? "" : `${window.startDay}|${window.endDay}`;

const windowBoundsOf = (
  windows: readonly BookingWindow[],
): BookingDateBounds | undefined => {
  if (!windows.every(isNotNullish)) return;
  const { end, start } = intervalBounds(
    windows,
    (window) => window.startDay,
    (window) => window.endDay,
  );
  return { maxEndExclusive: end, minStart: start };
};

/** Load all booking lines, requirements, allocations, and date-filtered picker
 *  candidates for `/admin/attendees/:attendeeId/stock`. Scopes listing links,
 *  pools, logistics agents, and daily active allocations to this attendee's
 *  lines and booking windows, while keeping all usable items selectable. */
export const loadAttendeeStockTabData = async (
  attendeeId: number,
): Promise<AttendeeStockLineView[]> => {
  const [lines, allocs] = await readBatchPrimary([
    customerBookingRows()
      .where((line) => [
        equal(line.attendeeId, attendeeId),
        greaterThan(line.quantity, 0),
      ])
      .sortedBy("startAt", "listingId")
      .select((line) => ({
        ...bookingLineBaseSelect(line),
        ...pick(line, [
          "endAgentId",
          "endDone",
          "endTime",
          "startAgentId",
          "startDone",
          "startTime",
        ]),
        refunded: refundedForBooking(refundedRowOf(line)),
      })),
    attendeeAllocations(attendeeId)
      .orderBy(newestFirst)
      .select(bookingAllocationColumns),
  ]);
  if (lines.length === 0) return [];

  const timezone = settingsRead.timezone;
  const datedLines = lines.map((line) => ({
    line,
    window: bookingWindowOf(line, timezone),
  }));
  const lineWindows = datedLines.map(({ window }) => window);
  const lineListingIds = unique(lines.map((line) => line.listingId));
  const agentIds = unique(
    compact(lines.flatMap((line) => [line.startAgentId, line.endAgentId])),
  );
  const [allItems, allActive, poolLinks, itemLinks, kitLinks, pools, agents] =
    await readBatchPrimary([
      stockItemsWithLocationsQuery(),
      activeAllocationsWithWindowsQuery(undefined, windowBoundsOf(lineWindows)),
      from(tables.stock_pool_listings)
        .where({ listingId: lineListingIds })
        .everyColumn(),
      from(tables.stock_item_listings)
        .where({ listingId: lineListingIds })
        .everyColumn(),
      allKitLinksQuery(),
      stockPoolsWhere((pool) =>
        inQuery(
          pool.id,
          from(tables.stock_pool_listings)
            .where({ listingId: lineListingIds })
            .values((link) => link.poolId),
        ),
      ),
      from(tables.logistics_agents).where({ id: agentIds }).pick("id", "name"),
    ]);

  const poolById = byId(pools);
  const itemById = byId(allItems);
  const agentById = byId(agents);
  const agentNameOf = (id: number | null) =>
    id === null ? null : requiredMapValue(agentById, id).name;
  const requirementsFor = bookingRequirementsOf(
    { itemLinks, items: allItems, kitLinks, poolLinks },
    itemById,
  );
  const allocsByLine = Map.groupBy(allocs, (alloc) => alloc.listingAttendeeId);
  const activeIntervalsByItem = groupActiveAllocationsByItem(
    allActive,
    timezone,
  );
  // Every required path starts with a required edge.
  const itemsWithKit = new Set(
    requiredKitItemIds(kitLinks, (link) => link.parentItemId),
  );
  type PickerItem = (typeof allItems)[number];
  const usableItems = sortedByString((item: PickerItem) => item.sku)(
    allItems.filter(isStockItemUsable),
  );
  // Compute overlap peaks once per distinct booking window across all lines.
  const freeByWindowKey = new Map(
    uniqueBy(bookingWindowKey)(lineWindows).map((window) => [
      bookingWindowKey(window),
      new Map(
        usableItems.map((item) => [
          item.id,
          item.quantity -
            peakOverlappingQuantity(
              activeIntervalsByItem.get(item.id) ?? [],
              window,
            ).peak,
        ]),
      ),
    ]),
  );

  return datedLines.map(({ line, window }) => {
    const freeForWindow = requiredMapValue(
      freeByWindowKey,
      bookingWindowKey(window),
    );
    const lineAllocs = allocsByLine.get(line.id) ?? [];
    const activeLineAllocs = lineAllocs.filter(isAllocationActive);
    const expected = requirementsFor({
      listingId: line.listingId,
      quantity: line.quantity,
      refunded: Boolean(line.refunded),
    });
    const assigned = creditBookingAllocations(
      expected,
      activeLineAllocs.flatMap((row) =>
        isStockItemUsable({
          status: row.itemStatus,
          trackingMode: row.trackingMode,
        })
          ? [
              {
                itemId: row.stockItemId,
                poolId: row.poolId,
                quantity: row.quantity,
              },
            ]
          : [],
      ),
    );
    const requirements = [...expected.entries()].map(([key, required]) => {
      const { id, kind } = parseResourceKey(key);
      const allocated = assigned.get(key) ?? 0;
      if (kind === "pool") {
        return {
          allocated,
          id,
          kind,
          name: requiredMapValue(poolById, id).name,
          required,
        };
      }
      const item = requiredMapValue(itemById, id);
      return {
        allocated,
        id,
        kind,
        name: `${item.sku} — ${item.name}`,
        required,
      };
    });

    const candidates = mapNotNullish((item: PickerItem) => {
      const freeQuantity = requiredMapValue(freeForWindow, item.id);
      if (freeQuantity <= 0) return null;
      return {
        ...pick(item, [
          "id",
          "locationPath",
          "name",
          "sku",
          "status",
          "trackingMode",
        ]),
        freeQuantity,
        hasRequiredKit: itemsWithKit.has(item.id),
        recommended:
          expected.has(`item:${item.id}`) ||
          (item.poolId !== null && expected.has(`pool:${item.poolId}`)),
      } as const;
    })(usableItems);

    return {
      ...pick(line, [
        "endAt",
        "endTime",
        "listingDate",
        "listingName",
        "quantity",
        "startAt",
        "startTime",
      ]),
      allocations: lineAllocs,
      candidates,
      endAgentName: agentNameOf(line.endAgentId),
      endDone: line.endDone === 1,
      listingAttendeeId: line.id,
      requirements,
      startAgentName: agentNameOf(line.startAgentId),
      startDone: line.startDone === 1,
    } as const;
  });
};
