import { customerBookingRows } from "#db/attendees/booking-lines.ts";
import { readBatchPrimary } from "#db/read.ts";
import { inQuery } from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import type { SqlStatement } from "#db/sql.ts";
import {
  activeAllocationWindows,
  allocationWindowSelect,
} from "#db/stock/allocations/guards.ts";
import { demandReads } from "#db/stock/allocations/picker.ts";
import {
  type ActiveBookingAllocation,
  orderAllocationsQuery,
} from "#db/stock/allocations/reads.ts";
import {
  customerStockLineWithDateSelect,
  toStockBooking,
} from "#db/stock/forecast/catalog-reads.ts";
import { activeHoldRowsQuery } from "#db/stock/hold-reads.ts";
import { stockPoolsWhere } from "#db/stock/listing-links.ts";
import { poolListingLinks } from "#db/stock/pools.ts";
import { byId, mapBy, requiredMapValue } from "#fp";
import {
  checkoutBlockers,
  type LineHandover,
} from "#shared/stock/allocations/handover.ts";
import {
  type BookingWindow,
  groupAllocationsByItem,
  isWindowOverdueOn,
} from "#shared/stock/allocations/rules.ts";
import {
  coverBooking,
  type DemandBooking,
  indexDemand,
  parseResourceKey,
  type StockResourceSummary,
} from "#shared/stock/forecast/demand.ts";
import { stockItemLabel } from "#shared/stock/format.ts";
import { holdIntervals } from "#shared/stock/holds.ts";
import {
  KitQuantityOverflow,
  readKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import { isAllocationActive } from "#shared/stock/machines.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export type OrderStockLine = LineHandover & {
  readonly allocations: readonly (ActiveBookingAllocation & {
    /** @unread-fields dynamic-read: singleFormFor reads AllocationActionRow. */
    readonly checkoutBlocked: boolean;
  })[];
  readonly bulkBlocked: boolean;
  readonly extras: readonly { readonly count: number; readonly sku: string }[];
  readonly minimumKit: boolean;
  readonly overdue: boolean;
  readonly requirements: readonly (StockResourceSummary & {
    readonly required: number;
  })[];
};

/** A reservation can leave early, so read competing claims outside the hire dates too. */
const checkoutReads = (lineIds: readonly number[], today: DateString) => {
  const ids = from(tables.stock_allocations)
    .as("reservation")
    .where({ listingAttendeeId: lineIds, status: "reserved" })
    .values((row) => row.stockItemId);
  const claims = activeAllocationWindows()
    .where((row) => inQuery(row.stockItemId, ids))
    .select((row) => ({
      ...allocationWindowSelect(row, row.listing.date),
      attendeeId: row.listingAttendee.attendeeId,
    }));
  return [claims, activeHoldRowsQuery(today, ids)] as const;
};

type StockScope = {
  readonly lineIds: readonly number[];
  readonly listingIds: readonly number[];
  readonly today: DateString;
  readonly timezone: string;
  readonly view: "stock" | "delivery";
};

type OrderLine = DemandBooking & {
  readonly window: BookingWindow;
};

/** Keep the picker or the delivery lines in the same batch as their stock. */
export const readOrderStock = async <
  const Extra extends readonly SqlStatement[],
>(
  { lineIds, listingIds, today, timezone, view }: StockScope,
  ...other: Extra
) => {
  const [
    allocations,
    claims,
    holds,
    demand,
    kitLinks,
    names,
    poolLinks,
    itemLinks,
    pools,
    ...extra
  ] = await readBatchPrimary([
    orderAllocationsQuery(lineIds, view),
    ...checkoutReads(lineIds, today),
    ...demandReads(listingIds),
    from(tables.stock_pool_listings)
      .where({ listingId: listingIds })
      .everyColumn(),
    from(tables.stock_item_listings)
      .where({ listingId: listingIds })
      .everyColumn(),
    stockPoolsWhere((pool) =>
      inQuery(pool.id, poolListingLinks.linkedParentIds(listingIds)),
    ),
    ...other,
  ]);
  const byBooking = Map.groupBy(allocations, (row) => row.listingAttendeeId);
  const byItem = groupAllocationsByItem(claims, timezone);
  const held = Map.groupBy(holdIntervals(holds), (hold) => hold.stockItemId);
  const poolById = byId(pools);
  const itemById = byId(names);
  const index = indexDemand(
    { itemLinks, items: demand, kitLinks, poolLinks },
    byId(demand),
  );
  const lineStock = (booking: OrderLine): OrderStockLine => {
    const rows = byBooking.get(booking.listingAttendeeId) ?? [];
    const active = rows.filter(isAllocationActive);
    const checkedOut = active.some((row) => row.status === "checked_out");
    const reservations = active.flatMap((row) =>
      row.status === "reserved"
        ? [
            {
              active: requiredMapValue(byItem, row.stockItemId),
              holds: held.get(row.stockItemId) ?? [],
              id: row.id,
              item: {
                quantity: row.itemQuantity,
                status: row.itemStatus,
                trackingMode: row.trackingMode,
              },
              quantity: row.quantity,
              sku: row.sku,
              stockItemId: row.stockItemId,
              today,
              window: booking.window,
            },
          ]
        : [],
    );
    const blockers = checkoutBlockers(reservations);
    const bulkBlocked = blockers.length > 0;
    const blockedIds = new Set(
      bulkBlocked
        ? reservations.flatMap((row) =>
            reservations.length === 1 || checkoutBlockers([row]).length > 0
              ? [row.id]
              : [],
          )
        : [],
    );
    const custody = {
      allocations: rows.map((row) => ({
        ...row,
        checkoutBlocked: blockedIds.has(row.id),
      })),
      blockers,
      bulkBlocked,
      checkedOut,
      overdue: checkedOut && isWindowOverdueOn(booking.window, today),
      refunded: booking.refunded && active.length > 0,
      reservations,
    };
    const coverage = readKitQuantity(() => {
      const {
        allocated,
        outstanding,
        requirements,
        uncreditedByItem,
        unresolvedPools,
      } = coverBooking(index, booking, active, { kind: "committed" });
      const skus = mapBy(
        "stockItemId",
        (row: ActiveBookingAllocation) => row.sku,
      )(active);
      return {
        extras: Array.from(uncreditedByItem, ([id, count]) => ({
          count,
          sku: requiredMapValue(skus, id),
        })),
        minimumKit: unresolvedPools.size > 0,
        outstanding,
        overflowItemId: null,
        requirements: Array.from(requirements, ([key, required]) => {
          const { id, kind } = parseResourceKey(key);
          const name =
            kind === "pool"
              ? requiredMapValue(poolById, id).name
              : stockItemLabel(requiredMapValue(itemById, id));
          return {
            allocated: allocated.get(key) ?? 0,
            id,
            kind,
            name,
            required,
          };
        }),
      };
    });
    if (coverage instanceof KitQuantityOverflow) {
      return {
        ...custody,
        extras: [],
        minimumKit: false,
        outstanding: new Map(),
        overflowItemId: coverage.itemId,
        requirements: [],
      };
    }
    return { ...custody, ...coverage };
  };
  return { demand, extra, lineStock };
};

export const readDeliveryStock = async (scope: Omit<StockScope, "view">) => {
  const {
    extra: [lines],
    lineStock,
  } = await readOrderStock(
    { ...scope, view: "delivery" },
    customerBookingRows()
      .where({ id: scope.lineIds })
      .select(customerStockLineWithDateSelect),
  );
  return new Map(
    lines.map((line) => [
      line.id,
      lineStock(toStockBooking(line, scope.timezone)),
    ]),
  );
};
