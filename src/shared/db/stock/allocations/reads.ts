/**
 * Read projections for stock allocations across Admin JSON API, attendee
 * Overview/Logistics summaries, item Overview, and delivery run sheet.
 */

import { pick } from "@std/collections/pick";
import { decryptAttendeeNames } from "#db/attendees/queries.ts";
import { queryOnePrimary } from "#db/client.ts";
import { readBatchPrimary, readRows } from "#db/read.ts";
import {
  type Condition,
  desc,
  type Expr,
  equal,
  equalIf,
  inQuery,
  inStatement,
  literal,
  valued,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, NodeOf } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import { type RowsStatement, type SqlStatement, sql } from "#db/sql.ts";
import {
  ALLOCATION_ROW_COLS,
  activeAllocationsWithWindowsQuery,
  allocationWindowSelect,
} from "#db/stock/allocations/guards.ts";
import { reviewAllocationLoss } from "#db/stock/allocations/loss.ts";
import { activeAllocation } from "#db/stock/allocations/on-hand.ts";
import type { StockAllocation } from "#db/stock/allocations/writes.ts";
import { activeHoldsQuery, liveHoldRows } from "#db/stock/hold-reads.ts";
import { findStockRow } from "#db/stock/revision-writes.ts";
import { byId, requiredMapValue, uniqueBy } from "#fp";
import { requireValue } from "#shared/required-value.ts";
import type {
  LossAllocationRow,
  LossImpactAnalysis,
} from "#shared/stock/allocations/loss-impact.ts";
import {
  type StockBookingDates,
  withBookingWindows,
} from "#shared/stock/allocations/rules.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import {
  isAllocationActive,
  type StockAllocationStatus,
  type StockItemStatus,
} from "#shared/stock/machines.ts";
import { todayDateInTz } from "#shared/timezone.ts";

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

const allocationSummaryColumns = (
  alloc: NodeOf<ReturnType<typeof allocWithItem>>,
) => ({
  ...pick(alloc, ALLOCATION_ROW_COLS),
  itemName: alloc.stockItem.name,
  sku: alloc.stockItem.sku,
  trackingMode: alloc.stockItem.trackingMode,
});

const allocWithItem = () => from(allocTable, { stockItem: {} });

/** Minimal primary-read details rendered on the `mark_lost` confirmation page. */
type StockAllocationConfirmView = AllocationSummaryFields & {
  readonly itemQuantity: number;
};

const lossAllocationQuery = (id: number) =>
  allocWithItem()
    .where({ id })
    .select((alloc) => ({
      ...allocationSummaryColumns(alloc),
      itemQuantity: alloc.stockItem.quantity,
    }));

/** Read only an allocation's plaintext id and item id for POST confirmation. */
export const getStockAllocationItemId = (
  id: number,
): Promise<{ readonly id: number; readonly stockItemId: number } | null> =>
  queryOnePrimary(from(allocTable).where({ id }).pick("id", "stockItemId"));

export type StockAllocationListFilters = {
  readonly attendeeId?: number | undefined;
  readonly listingAttendeeId?: number | undefined;
  readonly status?: StockAllocationStatus | undefined;
  readonly stockItemId?: number | undefined;
};

const allocationStatusFilter = (
  alloc: Node<"stock_allocations">,
  status: StockAllocationStatus | undefined,
): readonly Condition[] =>
  status !== undefined && isAllocationActive({ status })
    ? [activeAllocation(alloc), equal(alloc.status, literal(status))]
    : [equalIf(alloc.status, status)];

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
        ...allocationStatusFilter(alloc, filters.status),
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
  ...allocationSummaryColumns(alloc),
  itemStatus: alloc.stockItem.status,
  listingAttendeeId: alloc.listingAttendeeId,
  locationId: alloc.stockItem.locationId,
  locationPath: alloc.stockItem.location.path,
});

/** Attendee tabs and run sheets need no owner key.
 *  @unread-fields dynamic-read: allocatedBy keys and transition targets. */
export type ActiveBookingAllocation = AllocationSummaryFields & {
  readonly itemStatus: StockItemStatus;
  readonly listingAttendeeId: number;
  readonly locationId: number;
  readonly locationPath: string;
};

/** The Stock tab includes past actions. Drivers see only active assignments. */
export const orderAllocationsQuery = (
  lineIds: readonly number[],
  view: "stock" | "delivery",
) => {
  const read = bookingAllocations().where({ listingAttendeeId: lineIds });
  const scoped =
    view === "stock"
      ? read.orderBy(newestFirst)
      : read.where(activeAllocation).sortedBy("id");
  return scoped.select((alloc) => ({
    ...bookingAllocationColumns(alloc),
    itemQuantity: alloc.stockItem.quantity,
  }));
};

/** Typed statement for one attendee's active stock allocations. */
export const attendeeActiveAllocationsQuery = (attendeeId: number) =>
  bookingAllocations()
    .where((alloc) => equal(alloc.listingAttendee.attendeeId, attendeeId))
    .where(activeAllocation)
    .sortedBy("id")
    .select(bookingAllocationColumns);

/** Read active allocations for one attendee when the warehouse feature is enabled. */
export const readAttendeeActiveAllocations = (
  attendeeId: number,
): Promise<ActiveBookingAllocation[]> =>
  settingsRead.features.warehouse
    ? readRows(attendeeActiveAllocationsQuery(attendeeId))
    : Promise.resolve([]);

const itemAllocationColumns = (
  alloc: Node<
    "stock_allocations",
    {
      listingAttendee: {
        attendee: Record<never, never>;
        listing: Record<never, never>;
      };
    }
  >,
) => ({
  ...allocationWindowSelect(alloc, alloc.listingAttendee.listing.date),
  attendeeId: alloc.listingAttendee.attendeeId,
  listingName: alloc.listingAttendee.listing.name,
  piiBlob: alloc.listingAttendee.attendee.piiBlob,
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

const itemAllocationsBase = () =>
  from(allocTable, { listingAttendee: { attendee: {}, listing: {} } });

/** The item Overview shows the 50 most recent allocations with sealed PII for
 *  in-memory attendee name decryption (no second DB round-trip). */
export const itemAllocationsQuery = (
  stockItemId: number,
): RowsStatement<
  Omit<ItemAllocationView, "attendeeName"> & { readonly piiBlob: string }
> =>
  itemAllocationsBase()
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

/** Replace each row's `piiBlob` with its decrypted `attendeeName`. */
export const decryptAttendeeRows = async <
  Row extends { readonly attendeeId: number; readonly piiBlob: string },
>(
  rows: readonly Row[],
  getPrivateKey: () => Promise<CryptoKey>,
): Promise<(Omit<Row, "piiBlob"> & { readonly attendeeName: string })[]> => {
  if (rows.length === 0) return [];
  const contacts = uniqueBy((row: Row) => row.attendeeId)(rows).map(
    ({ attendeeId, piiBlob }) => ({ id: attendeeId, piiBlob }),
  );
  const names = await decryptAttendeeNames(contacts, await getPrivateKey());
  return rows.map(({ piiBlob: _piiBlob, ...row }) =>
    withAttendeeName(names)(row),
  );
};

/** Live mark-lost confirmation preview with before/after shortage impact. */
export type StockAllocationMarkLostReady = {
  readonly affectedOrders: readonly ItemAllocationView[];
  readonly allocation: StockAllocationConfirmView;
  readonly impact: LossImpactAnalysis;
  readonly kind: "ready";
  readonly pastOrders: readonly ItemAllocationView[];
  readonly previewToken: string;
  readonly undatedOrders: readonly ItemAllocationView[];
};

export type StockAllocationMarkLostPreview =
  | StockAllocationMarkLostReady
  | {
      readonly allocation: StockAllocationConfirmView;
      readonly kind: "not_checked_out";
    };

const readLossPreview = async <
  Row extends StockBookingDates & Omit<LossAllocationRow, "window">,
>(
  id: number,
  rowsFor: (itemIds: SqlStatement) => RowsStatement<Row>,
) => {
  const itemIds = from(allocTable)
    .as("reviewed_allocation")
    .where({ id, status: "checked_out" })
    .values((row) => row.stockItemId);
  const timezone = settingsRead.timezone;
  const today = todayDateInTz(timezone);
  const [[allocation], activeRows, holds] = await readBatchPrimary([
    lossAllocationQuery(id),
    rowsFor(itemIds),
    activeHoldsQuery(today, itemIds),
  ]);
  if (allocation === undefined) return null;
  if (allocation.status !== "checked_out") {
    return { allocation, kind: "not_checked_out" as const };
  }
  const remainingRows = activeRows.filter((row) => row.id !== allocation.id);
  const review = reviewAllocationLoss({
    allocation,
    holds,
    item: {
      id: allocation.stockItemId,
      quantity: allocation.itemQuantity,
      sku: allocation.sku,
      trackingMode: allocation.trackingMode,
    },
    remainingActive: withBookingWindows(remainingRows, timezone),
    today,
  });
  return { ...review, allocation, kind: "ready" as const, remainingRows };
};

/** The API needs allocation ids and dates, not private customer details. */
export const loadStockAllocationLossImpact = (id: number) =>
  readLossPreview(id, activeAllocationsWithWindowsQuery);

/** Only the site needs names for the orders in the review. */
export const loadStockAllocationMarkLostPreview = async (
  id: number,
  getPrivateKey: () => Promise<CryptoKey>,
): Promise<StockAllocationMarkLostPreview | null> => {
  const preview = await readLossPreview(id, (itemIds) =>
    itemAllocationsBase()
      .where((alloc) => [
        inStatement(alloc.stockItemId, itemIds),
        activeAllocation(alloc),
      ])
      .select(itemAllocationColumns),
  );
  if (preview === null || preview.kind !== "ready") return preview;
  const { remainingRows, ...review } = preview;
  const { affectedOrders, pastOrders, undatedOrders } = review.impact;
  const wanted = new Set(
    [...affectedOrders, ...pastOrders, ...undatedOrders].map((row) => row.id),
  );
  const needed = remainingRows.filter((row) => wanted.has(row.id));
  const orders = byId(await decryptAttendeeRows(needed, getPrivateKey));
  const orderFor = (row: LossAllocationRow) => requiredMapValue(orders, row.id);
  return {
    ...review,
    affectedOrders: affectedOrders.map(orderFor),
    pastOrders: pastOrders.map(orderFor),
    undatedOrders: undatedOrders.map(orderFor),
  };
};

const WAREHOUSE_BLOCKING_ORDERS_LIMIT = 25;

/** One customer order holding active stock that blocks turning Warehouse off. */
export type WarehouseBlockingOrder = {
  readonly attendeeId: number;
  readonly attendeeName: string;
};

/** Bounded active-order probe shown on `/admin/features/warehouse`. */
export type WarehouseBlockingOrders = {
  readonly holdCount: number;
  readonly orders: readonly WarehouseBlockingOrder[];
  readonly total: number;
};

const activeOrderSampleQuery = (limit: number) =>
  from(allocTable, { listingAttendee: { attendee: {} } })
    .where(activeAllocation)
    .groupBy((alloc) => [alloc.listingAttendee.attendeeId])
    .orderBy((alloc) => [alloc.listingAttendee.attendeeId])
    .limit(limit)
    .select((alloc) => ({
      attendeeId: alloc.listingAttendee.attendeeId,
      piiBlob: alloc.listingAttendee.attendee.piiBlob,
    }));

const activeOrderCountQuery = () =>
  from(allocTable, { listingAttendee: {} })
    .where(activeAllocation)
    .select((alloc) => ({
      total: valued<number>(
        sql`COUNT(DISTINCT ${alloc.listingAttendee.attendeeId})`,
      ),
    }));

/** Read up to `limit` distinct orders holding active stock plus the exact total
 *  distinct order count in one primary batch. */
export const loadWarehouseBlockingOrders = async (
  getPrivateKey: () => Promise<CryptoKey>,
  limit = WAREHOUSE_BLOCKING_ORDERS_LIMIT,
): Promise<WarehouseBlockingOrders> => {
  const [sampleRows, countRows, holdRows] = await readBatchPrimary([
    activeOrderSampleQuery(limit),
    activeOrderCountQuery(),
    liveHoldRows(todayDateInTz(settingsRead.timezone)).count(),
  ]);
  const orders = await decryptAttendeeRows(sampleRows, getPrivateKey);
  return {
    holdCount: Number(
      requireValue(holdRows[0], "Live hold count missing").count,
    ),
    orders,
    total: Number(
      requireValue(countRows[0], "Active order count missing").total,
    ),
  };
};
