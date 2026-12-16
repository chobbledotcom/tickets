/**
 * Read projections for stock allocations across Admin JSON API, attendee
 * Overview/Logistics summaries, item Overview, and delivery run sheet.
 */

import { pick } from "@std/collections/pick";
import { decryptAttendeeNames } from "#db/attendees/queries.ts";
import { queryOnePrimary } from "#db/client.ts";
import { readRows } from "#db/read.ts";
import {
  type Condition,
  desc,
  type Expr,
  equal,
  equalIf,
  inQuery,
  literal,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node, NodeOf } from "#db/select/shape.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import {
  ALLOCATION_ROW_COLS,
  allocationWindowSelect,
} from "#db/stock/allocation-guards.ts";
import type { StockAllocation } from "#db/stock/allocations.ts";
import { activeAllocation } from "#db/stock/on-hand.ts";
import { findStockRow } from "#db/stock/revision-writes.ts";
import { requiredMapValue, uniqueBy } from "#fp";
import type { StockBookingDates } from "#shared/stock/allocations.ts";
import type { StockItemCoreFields } from "#shared/stock/calculators.ts";
import {
  isAllocationActive,
  type StockAllocationStatus,
  type StockItemStatus,
} from "#shared/stock/machines.ts";

const allocTable = tables.stock_allocations;
export const newestFirst = (alloc: { readonly id: Expr<number> }) => [
  desc(alloc.id),
];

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
export type StockAllocationConfirmView = AllocationSummaryFields & {
  readonly itemQuantity: number;
};

/** Read one stock allocation with its item's SKU, name, and stock quantity. */
export const getStockAllocationForConfirm = (
  id: number,
): Promise<StockAllocationConfirmView | null> =>
  queryOnePrimary(
    allocWithItem()
      .where({ id })
      .select((alloc) => ({
        ...allocationSummaryColumns(alloc),
        itemQuantity: alloc.stockItem.quantity,
      })),
  );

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

export const bookingAllocationColumns = (
  alloc: NodeOf<BookingAllocationRead>,
) => ({
  ...allocationSummaryColumns(alloc),
  itemStatus: alloc.stockItem.status,
  listingAttendeeId: alloc.listingAttendeeId,
  locationPath: alloc.stockItem.location.path,
  poolId: alloc.stockItem.poolId,
});

/** Attendee tabs and run sheets need no owner key.
 *  @unread-fields dynamic-read: allocatedBy keys and transition targets. */
export type ActiveBookingAllocation = AllocationSummaryFields & {
  readonly itemStatus: StockItemStatus;
  readonly listingAttendeeId: number;
  readonly locationPath: string;
  readonly poolId: number | null;
};

export const attendeeAllocations = (attendeeId: number) =>
  bookingAllocations().where((alloc) =>
    equal(alloc.listingAttendee.attendeeId, attendeeId),
  );

const activeAllocationsQuery = (read: BookingAllocationRead) =>
  read.where(activeAllocation).sortedBy("id").select(bookingAllocationColumns);

/** Typed statement for one attendee's active stock allocations. */
export const attendeeActiveAllocationsQuery = (attendeeId: number) =>
  activeAllocationsQuery(attendeeAllocations(attendeeId));

/** Read active allocations for one attendee when the warehouse feature is enabled. */
export const readAttendeeActiveAllocations = (
  attendeeId: number,
): Promise<ActiveBookingAllocation[]> =>
  settingsRead.features.warehouse
    ? readRows(attendeeActiveAllocationsQuery(attendeeId))
    : Promise.resolve([]);

/** Active allocations for a specific list of `listing_attendees.id` rows on
 *  `/admin/deliveries`, when the warehouse feature is enabled. Zero owner-key
 *  PII decrypted. */
export const activeAllocationsForBookingRowIds = async (
  listingAttendeeIds: readonly number[],
): Promise<ReadonlyMap<number, readonly ActiveBookingAllocation[]>> => {
  if (!settingsRead.features.warehouse) return new Map();
  const rows = await readRows(
    activeAllocationsQuery(
      bookingAllocations().where({ listingAttendeeId: listingAttendeeIds }),
    ),
  );
  return Map.groupBy(rows, (row) => row.listingAttendeeId);
};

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

/** The item Overview shows the 50 most recent allocations with sealed PII for
 *  in-memory attendee name decryption (no second DB round-trip). */
export const itemAllocationsQuery = (
  stockItemId: number,
): RowsStatement<
  Omit<ItemAllocationView, "attendeeName"> & { readonly piiBlob: string }
> =>
  from(allocTable, { listingAttendee: { attendee: {}, listing: {} } })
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
