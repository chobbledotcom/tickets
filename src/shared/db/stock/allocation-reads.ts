/**
 * Read projections for stock allocations across Admin JSON API, attendee Stock
 * and Logistics tabs, attendee Overview, item Overview, and delivery run sheet.
 */

import { pick } from "@std/collections";
import { getAttendeeNamesByIds } from "#db/attendees/queries.ts";
import { readBatchPrimary, readRows } from "#db/read.ts";
import {
  among,
  type Condition,
  desc,
  equal,
  equalIf,
  greaterThan,
  inQuery,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  type AllocationWindowFields,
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
import { byId, requiredMapValue, sumByKey, unique } from "#fp";
import {
  bookingWindowOf,
  peakOverlappingQuantity,
} from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import type { ForecastResourceRow } from "#shared/stock/forecast.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  isAllocationActive,
  isStockItemUsable,
  type StockAllocationStatus,
  type StockItemStatus,
} from "#shared/stock/machines.ts";

const allocTable = tables.stock_allocations;

/** Read one stock allocation by id, or null when missing. */
export const getStockAllocation = findStockRow(allocTable);

export type StockAllocationListFilters = {
  readonly attendeeId?: number | undefined;
  readonly listingAttendeeId?: number | undefined;
  readonly status?: StockAllocationStatus | undefined;
  readonly stockItemId?: number | undefined;
};

/** List stock allocations matching optional filters (newest first). */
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
      .orderBy((alloc) => [desc(alloc.id)])
      .everyColumn(),
  );

/** One active allocation summary for attendee tabs and run sheets. Uses only
 *  DB-key-sealed item and location fields (zero owner-key PII).
 *  @unread-fields dynamic-read: read by propertyColumns. */
export type ActiveBookingAllocation = Pick<
  StockAllocation,
  | "id"
  | "listingAttendeeId"
  | "quantity"
  | "revision"
  | "status"
  | "stockItemId"
> & {
  readonly itemName: string;
  readonly itemStatus: StockItemStatus;
  readonly locationPath: string;
  readonly poolId: number | null;
  readonly sku: string;
};

type AllocationJoinNode = Node<
  "stock_allocations",
  {
    listingAttendee: Record<never, never>;
    stockItem: { location: Record<never, never> };
  }
>;

type AllocationQueryOptions = {
  readonly activeOnly: boolean;
  readonly newestFirst?: boolean;
};

const bookingAllocationsQuery = (
  filter: (alloc: AllocationJoinNode) => Condition,
  options: AllocationQueryOptions,
): RowsStatement<ActiveBookingAllocation> => {
  const scoped = from(allocTable, {
    listingAttendee: {},
    stockItem: { location: {} },
  }).where((alloc): readonly Condition[] => [
    filter(alloc),
    !options.activeOnly || among(alloc.status, ACTIVE_ALLOCATION_STATUSES),
  ]);
  const ordered = options.newestFirst
    ? scoped.orderBy((alloc) => [desc(alloc.id)])
    : scoped.sortedBy("id");
  return ordered.select((alloc) => ({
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
  }));
};

const attendeeAllocationsQuery = (
  attendeeId: number,
  options: AllocationQueryOptions,
): RowsStatement<ActiveBookingAllocation> =>
  bookingAllocationsQuery(
    (alloc) => equal(alloc.listingAttendee.attendeeId, attendeeId),
    options,
  );

/** Read active allocations for one attendee when the warehouse feature is enabled. */
export const readAttendeeActiveAllocations = (
  attendeeId: number,
): Promise<ActiveBookingAllocation[]> =>
  settingsRead.features.warehouse
    ? readRows(attendeeAllocationsQuery(attendeeId, { activeOnly: true }))
    : Promise.resolve([]);

/** Active allocations for a specific list of `listing_attendees.id` rows on
 *  `/admin/deliveries`. Zero owner-key PII decrypted. */
export const activeAllocationsForBookingRowIds = async (
  listingAttendeeIds: readonly number[],
): Promise<ReadonlyMap<number, readonly ActiveBookingAllocation[]>> => {
  const rows = await readRows(
    bookingAllocationsQuery(
      (alloc) => among(alloc.listingAttendeeId, listingAttendeeIds),
      { activeOnly: true },
    ),
  );
  return Map.groupBy(rows, (row) => row.listingAttendeeId);
};

/** One allocation row shown on `/admin/stock/items/:id` Overview.
 *  @unread-fields dynamic-read: revision is read via allocationActionsColumn. */
export type ItemAllocationView = AllocationWindowFields & {
  readonly attendeeId: number;
  readonly attendeeName: string;
  readonly listingName: string;
  readonly revision: number;
};

/** Query statement for recent allocations of one stock item (active first). */
export const itemAllocationsQuery = (stockItemId: number) =>
  from(allocTable, { listingAttendee: { listing: {} } })
    .where({ stockItemId })
    .orderBy((alloc) => [desc(alloc.id)])
    .limit(50)
    .select((alloc) => ({
      ...allocationWindowSelect(alloc),
      attendeeId: alloc.listingAttendee.attendeeId,
      listingName: alloc.listingAttendee.listing.name,
      revision: alloc.revision,
    }));

/** Decrypt each customer name once, after the query selects the visible rows. */
export const withAllocationAttendeeNames = async <
  Row extends { attendeeId: number },
>(
  rows: readonly Row[],
  privateKey: CryptoKey,
) => {
  const ids = unique(rows.map((row) => row.attendeeId));
  const names = await getAttendeeNamesByIds(ids, privateKey);
  return rows.map((row) => ({
    ...row,
    attendeeName: requiredMapValue(names, row.attendeeId),
  }));
};

/** Candidate stock item for the booking allocation picker, with live free
 *  quantity on that booking's date window. */
export type BookingPickerCandidate = Omit<StockItemCoreFields, "quantity"> & {
  readonly freeQuantity: number;
  readonly hasRequiredKit: boolean;
  readonly locationPath: string;
  readonly recommended: boolean;
};

/** One requirement row (from a pool or a direct item link) for a booking line. */
export type BookingStockRequirement = Pick<
  ForecastResourceRow,
  "id" | "kind" | "name" | "allocated"
> & {
  readonly required: number;
};

const agentNameOf = (
  agentById: ReadonlyMap<number, { readonly name: string }>,
  agentId: number | null,
): string | null =>
  agentId === null ? null : requiredMapValue(agentById, agentId).name;

/** One real customer booking line on `/admin/attendees/:id/stock`. */
export type AttendeeStockLineView = {
  readonly allocations: readonly ActiveBookingAllocation[];
  readonly candidates: readonly BookingPickerCandidate[];
  readonly endAgentName: string | null;
  readonly endAt: string | null;
  readonly endDone: boolean;
  readonly endTime: string;
  readonly listingAttendeeId: number;
  readonly listingDate: string;
  readonly listingName: string;
  readonly quantity: number;
  readonly requirements: readonly BookingStockRequirement[];
  readonly startAgentName: string | null;
  readonly startAt: string | null;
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
    attendeeAllocationsQuery(attendeeId, {
      activeOnly: false,
      newestFirst: true,
    }),
    stockItemsWithLocationsQuery(),
    activeAllocationsWithWindowsQuery(),
    ...stockCatalogLinkReads(),
    from(tables.logistics_agents).pick("id", "name"),
  ]);

  const timezone = settingsRead.timezone;
  const poolById = byId(pools);
  const itemById = byId(allItems);
  const agentById = byId(agents);
  const poolLinksByListing = Map.groupBy(poolLinks, (link) => link.listingId);
  const itemLinksByListing = Map.groupBy(itemLinks, (link) => link.listingId);
  const allocsByLine = Map.groupBy(allocs, (alloc) => alloc.listingAttendeeId);
  const activeIntervalsByItem = groupActiveAllocationsByItem(
    allActive,
    timezone,
  );
  // Every required path starts with a required edge.
  const itemsWithKit = new Set(
    kitLinks
      .filter((link) => link.requiredInKit)
      .map((link) => link.parentItemId),
  );
  const usableItems = allItems.filter((item) => isStockItemUsable(item));

  return lines.map((line) => {
    const window = bookingWindowOf(line, timezone);
    const lineAllocs = allocsByLine.get(line.id) ?? [];
    const activeLineAllocs = lineAllocs.filter((alloc) =>
      isAllocationActive(alloc),
    );
    const reqPools = poolLinksByListing.get(line.listingId) ?? [];
    const reqItems = itemLinksByListing.get(line.listingId) ?? [];
    const reqPoolIds = new Set(reqPools.map((link) => link.poolId));
    const reqItemIds = new Set(reqItems.map((link) => link.stockItemId));

    const allocatedBy = (key: "stockItemId" | "poolId") =>
      sumByKey(
        (row: ActiveBookingAllocation) => row[key],
        (row) => row.quantity,
      )(activeLineAllocs);
    const byPool = allocatedBy("poolId");
    const byItem = allocatedBy("stockItemId");
    const requirements: BookingStockRequirement[] = [
      ...reqPools.map((link) => ({
        allocated: byPool.get(link.poolId) ?? 0,
        id: link.poolId,
        kind: "pool" as const,
        name: requiredMapValue(poolById, link.poolId).name,
        required: line.quantity * link.quantityRequired,
      })),
      ...reqItems.map((link): BookingStockRequirement => {
        const item = requiredMapValue(itemById, link.stockItemId);
        return {
          allocated: byItem.get(item.id) ?? 0,
          id: item.id,
          kind: "item" as const,
          name: `${item.sku} — ${item.name}`,
          required: line.quantity * link.quantityRequired,
        };
      }),
    ];

    const candidates: BookingPickerCandidate[] = usableItems
      .flatMap((item): readonly BookingPickerCandidate[] => {
        const { peak } = peakOverlappingQuantity(
          activeIntervalsByItem.get(item.id) ?? [],
          window,
        );
        const freeQuantity = Math.max(0, item.quantity - peak);
        if (freeQuantity <= 0) return [];
        const recommended =
          reqItemIds.has(item.id) ||
          (item.poolId !== null && reqPoolIds.has(item.poolId));
        return [
          {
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
            recommended,
          },
        ];
      })
      .toSorted((a, b) =>
        a.recommended !== b.recommended
          ? a.recommended
            ? -1
            : 1
          : a.sku.localeCompare(b.sku),
      );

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
      endAgentName: agentNameOf(agentById, line.endAgentId),
      endDone: line.endDone === 1,
      listingAttendeeId: line.id,
      requirements,
      startAgentName: agentNameOf(agentById, line.startAgentId),
      startDone: line.startDone === 1,
    };
  });
};
