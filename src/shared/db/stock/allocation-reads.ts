/**
 * Read projections for stock allocations across Admin JSON API, attendee Stock
 * and Logistics tabs, attendee Overview, item Overview, and delivery run sheet.
 */

import { pick } from "@std/collections/pick";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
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
import {
  activeAllocationsWithWindowsQuery,
  allocationWindowSelect,
  bookingLineBaseSelect,
  groupActiveAllocationsByItem,
} from "#db/stock/allocation-guards.ts";
import type { StockAllocation } from "#db/stock/allocations.ts";
import {
  stockCatalogLinkReads,
  stockItemsWithLocationsQuery,
} from "#db/stock/listing-links.ts";
import { findStockRow } from "#db/stock/revision-writes.ts";
import { byId, mapNotNullish, requiredMapValue, unique } from "#fp";
import { sortedByString } from "#fp-strings";
import { requiredKitItemIds } from "#shared/stock/accessories.ts";
import {
  bookingWindowOf,
  peakOverlappingQuantity,
  type StockBookingDates,
} from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import {
  creditBookingAllocations,
  type StockResourceKey,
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
export type ActiveBookingAllocation = {
  readonly id: number;
  readonly itemName: string;
  readonly itemStatus: StockItemStatus;
  readonly listingAttendeeId: number;
  readonly locationPath: string;
  readonly poolId: number | null;
  readonly quantity: number;
  readonly revision: number;
  readonly sku: string;
  readonly status: StockAllocationStatus;
  readonly stockItemId: number;
  readonly trackingMode: StockItemCoreFields["trackingMode"];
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

/** Decrypt each customer name once on the primary, after selecting visible rows. */
export const withAllocationAttendeeNames = async <
  Row extends { attendeeId: number },
>(
  rows: readonly Row[],
  privateKey: CryptoKey,
) => {
  const ids = unique(rows.map((row) => row.attendeeId));
  const names = await getAttendeeNamesByIds(ids, privateKey, { primary: true });
  return rows.map((row) => ({
    ...row,
    attendeeName: requiredMapValue(names, row.attendeeId),
  }));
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

/** Load all booking lines, requirements, allocations, and date-filtered picker
 *  candidates for `/admin/attendees/:attendeeId/stock` in one primary batch. */
export const loadAttendeeStockTabData = async (
  attendeeId: number,
): Promise<AttendeeStockLineView[]> => {
  const [
    lines,
    allocs,
    allItems,
    allActive,
    poolLinks,
    itemLinks,
    kitLinks,
    pools,
    agents,
  ] = await readBatchPrimary([
    from(tables.listing_attendees, { listing: {} })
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
      })),
    attendeeAllocations(attendeeId)
      .orderBy(newestFirst)
      .select(bookingAllocationColumns),
    stockItemsWithLocationsQuery(),
    activeAllocationsWithWindowsQuery(),
    ...stockCatalogLinkReads(),
    from(tables.logistics_agents).pick("id", "name"),
  ]);

  const timezone = settingsRead.timezone;
  const poolById = byId(pools);
  const itemById = byId(allItems);
  const agentById = byId(agents);
  const agentNameOf = (id: number | null) =>
    id === null ? null : requiredMapValue(agentById, id).name;
  const poolLinksByListing = Map.groupBy(poolLinks, (link) => link.listingId);
  const itemLinksByListing = Map.groupBy(itemLinks, (link) => link.listingId);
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

  return lines.map((line) => {
    const window = bookingWindowOf(line, timezone);
    const lineAllocs = allocsByLine.get(line.id) ?? [];
    const activeLineAllocs = lineAllocs.filter(isAllocationActive);
    const reqPools = poolLinksByListing.get(line.listingId) ?? [];
    const reqItems = itemLinksByListing.get(line.listingId) ?? [];
    const reqPoolIds = new Set(reqPools.map((link) => link.poolId));
    const reqItemIds = new Set(reqItems.map((link) => link.stockItemId));

    const expected = new Map<StockResourceKey, number>([
      ...reqPools.map((link): readonly [StockResourceKey, number] => [
        `pool:${link.poolId}`,
        line.quantity * link.quantityRequired,
      ]),
      ...reqItems.map((link): readonly [StockResourceKey, number] => [
        `item:${link.stockItemId}`,
        line.quantity * link.quantityRequired,
      ]),
    ]);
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
    const requirements = [
      ...reqPools.map((link) => ({
        allocated: assigned.get(`pool:${link.poolId}`) ?? 0,
        id: link.poolId,
        kind: "pool" as const,
        name: requiredMapValue(poolById, link.poolId).name,
        required: line.quantity * link.quantityRequired,
      })),
      ...reqItems.map((link) => {
        const item = requiredMapValue(itemById, link.stockItemId);
        return {
          allocated: assigned.get(`item:${item.id}`) ?? 0,
          id: item.id,
          kind: "item" as const,
          name: `${item.sku} — ${item.name}`,
          required: line.quantity * link.quantityRequired,
        };
      }),
    ];

    const candidates = mapNotNullish((item: PickerItem) => {
      const { peak } = peakOverlappingQuantity(
        activeIntervalsByItem.get(item.id) ?? [],
        window,
      );
      const freeQuantity = item.quantity - peak;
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
          reqItemIds.has(item.id) ||
          (item.poolId !== null && reqPoolIds.has(item.poolId)),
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
