// effects: pure
/** Shared pure feasibility verifier and canonical review snapshot helpers used
 *  by both the cross-order planner search and atomic plan approval. */

import {
  byId,
  identity,
  mapBy,
  mapNotNullish,
  requiredMapValue,
  sumByKey,
} from "#fp";
import { addDays, dateRange } from "#shared/dates.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { findAllocationCapacityConflict } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type ActiveAllocationInterval,
  type AllocationCoreFields,
  type BookingWindow,
  manualReservationOf,
} from "#shared/stock/allocations/rules.ts";
import {
  type CreditedItemAllocation,
  creditableAllocationOf,
  creditBookingAllocationsByItem,
  type DemandCatalog,
  type DemandItem,
  lazyKitLookup,
  mergeItemCounts,
  mergeMaxByKey,
  resourceKey,
  type StockResourceKey,
  subtractItemCounts,
  usableQuantityByItem,
} from "#shared/stock/forecast/demand.ts";
import {
  type RequiredAccessory,
  safeKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import type { PlanBooking, ProposedPick } from "#shared/stock/plan/result.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import type { DateString } from "#shared/validation/date-string.ts";

export type { PlanBooking };

/** Active allocation with optional persisted id and revision. */
export type RevisionedAllocation = AllocationCoreFields & {
  readonly id?: number | undefined;
  readonly revision?: number | undefined;
};

/** Active allocation paired with its booking window (dated or undated). */
export type PlanAllocation = RevisionedAllocation & {
  readonly window: BookingWindow;
};

/** Catalog item with optional revision for canonical review snapshots. */
export type PlanItem = DemandItem & {
  readonly revision?: number | undefined;
};

/** Catalog snapshot passed to planner and verifier. */
export type PlanCatalog = DemandCatalog<PlanItem>;

/** Shared snapshot inputs for planning, reviewing, and verifying one group. */
export type PlanSnapshotInput = {
  readonly allocations: readonly PlanAllocation[];
  readonly bookings: readonly PlanBooking[];
  readonly catalog: PlanCatalog;
  readonly today: DateString;
};

export type PlanVerifyFailure =
  | "capacity_conflict"
  | "duplicate_pick"
  | "extra_or_mismatch_pick"
  | "incomplete_booking"
  | "invalid_pick"
  | "item_unavailable"
  | "manual_hold";

const groupByField =
  <Key extends string>(key: Key) =>
  <Row extends Record<Key, number>>(
    rows: readonly Row[],
  ): ReadonlyMap<number, readonly Row[]> =>
    Map.groupBy(rows, (row) => row[key]);

/** Group rows carrying `listingAttendeeId` by booking line id. */
export const groupByBooking = groupByField("listingAttendeeId");

/** Group rows carrying `stockItemId` by physical item id. */
export const groupByStockItem = groupByField("stockItemId");

/** Index booking rows uniquely by `listingAttendeeId`. */
export const indexByBookingId = <
  Row extends { readonly listingAttendeeId: number },
>(
  rows: readonly Row[],
): ReadonlyMap<number, Row> => mapBy("listingAttendeeId", identity<Row>)(rows);

/** Narrow a list of bookings to only those carrying a dated calendar window. */
export const datedBookingsOf = <Row extends { readonly window: BookingWindow }>(
  rows: readonly Row[],
): readonly (Row & { readonly window: NonNullable<BookingWindow> })[] =>
  mapNotNullish((row: Row) =>
    row.window === null ? null : { ...row, window: row.window },
  )(rows);

/** Keep only non-refunded bookings with positive quantity. */
export const activeBookingsOf = <
  Row extends { readonly quantity: number; readonly refunded: boolean },
>(
  rows: readonly Row[],
): readonly Row[] => rows.filter((row) => !row.refunded && row.quantity > 0);

/** Return a copy of rows sorted by ascending numeric `id`. */
export const sortById = <Row extends { readonly id: number }>(
  rows: readonly Row[],
): readonly Row[] => rows.toSorted((a, b) => a.id - b.id);

/** Expand one booking's explicit direct/pool needs scaled by booking quantity. */
export const bookingExplicitNeeds = (
  catalog: PlanCatalog,
  booking: Pick<PlanBooking, "listingId" | "quantity" | "refunded">,
): {
  readonly direct: ReadonlyMap<number, number>;
  readonly pools: ReadonlyMap<number, number>;
} => {
  if (booking.refunded || booking.quantity <= 0) {
    return { direct: new Map(), pools: new Map() };
  }
  const direct = sumByKey(
    (link: PlanCatalog["itemLinks"][number]) => link.stockItemId,
    (link) =>
      safeKitQuantity(
        booking.quantity * link.quantityRequired,
        link.stockItemId,
      ),
  )(catalog.itemLinks.filter((link) => link.listingId === booking.listingId));
  const pools = sumByKey(
    (link: PlanCatalog["poolLinks"][number]) => link.poolId,
    (link) =>
      safeKitQuantity(booking.quantity * link.quantityRequired, link.poolId),
  )(catalog.poolLinks.filter((link) => link.listingId === booking.listingId));
  return { direct, pools };
};

/** Compute exact total quantity required per physical item on one booking
 *  given its direct needs and chosen pool-member root quantities. */
export const exactItemRequirementsForBooking = (input: {
  readonly directNeeds: ReadonlyMap<number, number>;
  readonly poolMemberRoots: ReadonlyMap<number, number>;
  readonly requiredFor: (itemId: number) => readonly RequiredAccessory[];
}): ReadonlyMap<number, number> => {
  const rootCounts = mergeItemCounts(input.directNeeds, input.poolMemberRoots);
  for (const [id, count] of rootCounts) safeKitQuantity(count, id);
  const kitImplied = sumByKey(
    (entry: { readonly itemId: number; readonly qty: number }) => entry.itemId,
    (entry) => entry.qty,
  )(
    [...rootCounts.entries()].flatMap(([rootId, count]) =>
      input.requiredFor(rootId).map(({ itemId, quantityRequired }) => ({
        itemId,
        qty: safeKitQuantity(count * quantityRequired, itemId),
      })),
    ),
  );
  for (const [id, total] of kitImplied) safeKitQuantity(total, id);
  const directOrKit = mergeMaxByKey(input.directNeeds, kitImplied);
  const totals = mergeItemCounts(input.poolMemberRoots, directOrKit);
  for (const [id, total] of totals) safeKitQuantity(total, id);
  return totals;
};

/** Set of item IDs that currently hold a manual reservation. */
export const manualHoldItemIdsOf = (
  items: readonly DemandItem[],
  activeByItem: ReadonlyMap<number, readonly ActiveAllocationInterval[]>,
): ReadonlySet<number> =>
  new Set(
    items
      .filter((item) =>
        manualReservationOf(item, activeByItem.get(item.id) ?? []),
      )
      .map((item) => item.id),
  );

/** Build a combined `item:` / `pool:` resource count map. */
export const explicitResourceMap = (
  direct: ReadonlyMap<number, number>,
  pools: ReadonlyMap<number, number>,
): ReadonlyMap<StockResourceKey, number> =>
  new Map<StockResourceKey, number>([
    ...[...direct.entries()].map(
      ([id, qty]) => [resourceKey("item", id), qty] as const,
    ),
    ...[...pools.entries()].map(
      ([id, qty]) => [resourceKey("pool", id), qty] as const,
    ),
  ]);

type BookingCreditInput = {
  readonly booking: PlanBooking;
  readonly catalog: PlanCatalog;
  readonly fixedRows: readonly PlanAllocation[];
  readonly itemsById: ReadonlyMap<number, DemandItem>;
  readonly requiredFor: (itemId: number) => readonly RequiredAccessory[];
};

/** Credit fixed (plus optional proposed) usable allocations on one booking
 *  and expand exact item requirements for the resulting pool-member roots. */
export const creditAndExpandBooking = (
  input: BookingCreditInput & {
    readonly pickByItem?: ReadonlyMap<number, number> | undefined;
  },
) => {
  const { direct, pools } = bookingExplicitNeeds(input.catalog, input.booking);
  const fixedByItem = usableQuantityByItem(input.fixedRows, input.itemsById);
  const usableByItem =
    input.pickByItem === undefined
      ? fixedByItem
      : mergeItemCounts(fixedByItem, input.pickByItem);
  const usable = [...usableByItem.entries()].flatMap(([id, qty]) =>
    creditableAllocationOf(requiredMapValue(input.itemsById, id), qty),
  );
  const credited = creditBookingAllocationsByItem(
    explicitResourceMap(direct, pools),
    usable,
  );
  const directCredited = sumByKey(
    (row: CreditedItemAllocation) => row.itemId,
    (row) => row.toDirect,
  )(credited);
  const poolRows = credited.flatMap((row) =>
    row.poolId === null || row.toPool === 0
      ? []
      : [{ itemId: row.itemId, poolId: row.poolId, toPool: row.toPool }],
  );
  const poolCredited = sumByKey(
    (row: (typeof poolRows)[number]) => row.poolId,
    (row) => row.toPool,
  )(poolRows);
  const poolMemberRoots = new Map(
    poolRows
      .filter((row) => pools.has(row.poolId))
      .map((row) => [row.itemId, row.toPool] as const),
  );
  const exact = exactItemRequirementsForBooking({
    directNeeds: direct,
    poolMemberRoots,
    requiredFor: input.requiredFor,
  });
  return {
    direct,
    directCredited,
    exact,
    fixedByItem,
    poolCredited,
    poolMemberRoots,
    pools,
  };
};

const needsAllMet = (
  required: ReadonlyMap<number, number>,
  credited: ReadonlyMap<number, number>,
): boolean =>
  [...required.entries()].every(
    ([id, need]) => (credited.get(id) ?? 0) >= need,
  );

const mapsExactlyEqual = (
  left: ReadonlyMap<number, number>,
  right: ReadonlyMap<number, number>,
): boolean =>
  left.size === right.size &&
  [...left.entries()].every(([id, qty]) => right.get(id) === qty);

const verifyBookingPicks = (
  input: BookingCreditInput,
  picks: readonly ProposedPick[],
): Result<void, PlanVerifyFailure> => {
  const pickByItem = new Map(
    picks.map((pick) => [pick.stockItemId, pick.quantity] as const),
  );
  const { direct, directCredited, exact, fixedByItem, poolCredited, pools } =
    creditAndExpandBooking({ ...input, pickByItem });
  if (
    !needsAllMet(direct, directCredited) ||
    !needsAllMet(pools, poolCredited)
  ) {
    return errorResult("incomplete_booking");
  }
  const requiredPicks = subtractItemCounts(exact, fixedByItem);
  return mapsExactlyEqual(requiredPicks, pickByItem)
    ? okResult(undefined)
    : errorResult("extra_or_mismatch_pick");
};

const checkOnePickShape = (
  pick: ProposedPick,
  bookingsById: ReadonlyMap<number, PlanBooking>,
  itemsById: ReadonlyMap<number, DemandItem>,
  manualHolds: ReadonlySet<number>,
): PlanVerifyFailure | null => {
  if (pick.quantity <= 0 || !bookingsById.has(pick.listingAttendeeId)) {
    return "invalid_pick";
  }
  const item = itemsById.get(pick.stockItemId);
  if (item === undefined || !isStockItemUsable(item)) {
    return "item_unavailable";
  }
  if (manualHolds.has(item.id)) return "manual_hold";
  return item.trackingMode === UNIT_TRACKING_MODE &&
    pick.quantity > UNIT_QUANTITY
    ? "invalid_pick"
    : null;
};

const verifyGroupCapacity = (input: {
  readonly activeByItem: ReadonlyMap<number, readonly PlanAllocation[]>;
  readonly bookingsById: ReadonlyMap<number, PlanBooking>;
  readonly itemsById: ReadonlyMap<number, DemandItem>;
  readonly picks: readonly ProposedPick[];
  readonly today: DateString;
}): Result<void, PlanVerifyFailure> => {
  const picksByItem = groupByStockItem(input.picks);
  for (const [itemId, itemPicks] of picksByItem) {
    const item = requiredMapValue(input.itemsById, itemId);
    const conflict = findAllocationCapacityConflict({
      capacity: item.quantity,
      existing: input.activeByItem.get(itemId) ?? [],
      proposals: itemPicks.map((pick) => ({
        quantity: pick.quantity,
        status: "reserved",
        window: requiredMapValue(input.bookingsById, pick.listingAttendeeId)
          .window,
      })),
      today: input.today,
    });
    if (conflict !== null) return errorResult("capacity_conflict");
  }
  return okResult(undefined);
};

/** Verify that proposed picks meet every direct, pool, and kit need
 *  without borrowing manual holds or exceeding daily capacity. */
export const verifyGroupPlan = (
  input: PlanSnapshotInput & { readonly picks: readonly ProposedPick[] },
): Result<void, PlanVerifyFailure> => {
  if (input.picks.length === 0) return errorResult("invalid_pick");
  const uniquePairs = new Set(
    input.picks.map((p) => `${p.listingAttendeeId}:${p.stockItemId}`),
  );
  if (uniquePairs.size < input.picks.length) {
    return errorResult("duplicate_pick");
  }
  const itemsById = byId(input.catalog.items);
  const bookingsById = indexByBookingId(input.bookings);
  const activeByItem = groupByStockItem(input.allocations);
  const manualHolds = manualHoldItemIdsOf(input.catalog.items, activeByItem);
  for (const pick of input.picks) {
    const shapeError = checkOnePickShape(
      pick,
      bookingsById,
      itemsById,
      manualHolds,
    );
    if (shapeError !== null) return errorResult(shapeError);
  }
  const fixedByBooking = groupByBooking(input.allocations);
  const picksByBooking = groupByBooking(input.picks);
  const requiredFor = lazyKitLookup(input.catalog);
  for (const booking of input.bookings) {
    const check = verifyBookingPicks(
      {
        booking,
        catalog: input.catalog,
        fixedRows: fixedByBooking.get(booking.listingAttendeeId) ?? [],
        itemsById,
        requiredFor,
      },
      picksByBooking.get(booking.listingAttendeeId) ?? [],
    );
    if (!check.ok) return check;
  }
  return verifyGroupCapacity({
    activeByItem,
    bookingsById,
    itemsById,
    picks: input.picks,
    today: input.today,
  });
};

/** Distinct sorted calendar days covered by a set of dated booking windows. */
export const bookingWindowsDates = (
  windows: readonly NonNullable<BookingWindow>[],
): readonly DateString[] =>
  [
    ...new Set(
      windows.flatMap((window) =>
        dateRange(window.startDay, addDays(window.endDay, -1)),
      ),
    ),
  ].toSorted();
