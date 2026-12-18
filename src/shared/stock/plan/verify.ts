// effects: pure
/** Shared pure feasibility verifier and canonical review snapshot helpers used
 *  by both the cross-order planner search and atomic plan approval. */

import { byId, identity, mapBy, mapNotNullish, requiredMapValue } from "#fp";
import { addDays, dateRange } from "#shared/dates.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { findAllocationCapacityConflict } from "#shared/stock/allocations/custody-calendar.ts";
import {
  type ActiveAllocationInterval,
  type AllocationCoreFields,
  type BookingWindow,
  windowCoversDay,
} from "#shared/stock/allocations/rules.ts";
import {
  coverBooking,
  type DemandCatalog,
  type DemandIndex,
  type DemandItem,
  exactTotals,
  indexDemand,
  mergeItemCounts,
  subtractItemCounts,
} from "#shared/stock/forecast/demand.ts";
import {
  type KitNeeds,
  kitTotals,
} from "#shared/stock/forecast/pool-credits.ts";
import {
  claimsByItem,
  type HoldInterval,
  type ItemClaim,
} from "#shared/stock/holds.ts";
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
export type PlanAllocation = RevisionedAllocation & ActiveAllocationInterval;

/** Catalog item with optional revision for canonical review snapshots. */
export type PlanItem = DemandItem & {
  readonly revision?: number | undefined;
};

/** Catalog snapshot passed to planner and verifier. */
export type PlanCatalog = DemandCatalog<PlanItem> & {
  readonly holds?: readonly HoldInterval[];
};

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

/** Compute exact total quantity required per physical item on one booking
 *  given its direct needs and chosen pool-member root quantities. */
export const exactItemRequirementsForBooking = (
  input: KitNeeds & { readonly poolMemberRoots: ReadonlyMap<number, number> },
): ReadonlyMap<number, number> => {
  const rootCounts = mergeItemCounts(input.directNeeds, input.poolMemberRoots);
  return exactTotals(
    input.directNeeds,
    input.poolMemberRoots,
    kitTotals(rootCounts, input.requiredFor),
  );
};

const mapsExactlyEqual = (
  left: ReadonlyMap<number, number>,
  right: ReadonlyMap<number, number>,
): boolean =>
  left.size === right.size &&
  [...left.entries()].every(([id, qty]) => right.get(id) === qty);

const verifyBookingPicks = (
  index: DemandIndex,
  booking: PlanBooking,
  fixedRows: readonly PlanAllocation[],
  picks: readonly ProposedPick[],
): Result<void, PlanVerifyFailure> => {
  const { exact, fixedByItem, pickByItem, remDirect, unresolvedPools } =
    coverBooking(index, booking, fixedRows, { kind: "proposed", picks });
  if (remDirect.size > 0 || unresolvedPools.size > 0) {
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
): PlanVerifyFailure | null => {
  if (pick.quantity <= 0 || !bookingsById.has(pick.listingAttendeeId)) {
    return "invalid_pick";
  }
  const item = itemsById.get(pick.stockItemId);
  if (item === undefined || !isStockItemUsable(item)) {
    return "item_unavailable";
  }
  return item.trackingMode === UNIT_TRACKING_MODE &&
    pick.quantity > UNIT_QUANTITY
    ? "invalid_pick"
    : null;
};

const verifyGroupCapacity = (input: {
  readonly activeByItem: ReadonlyMap<number, readonly ItemClaim[]>;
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
    if (conflict !== null) {
      const manual = input.activeByItem
        .get(itemId)
        ?.some(
          (claim) =>
            claim.manual &&
            conflict.conflictDay !== null &&
            windowCoversDay(claim.window, conflict.conflictDay),
        );
      return errorResult(manual ? "manual_hold" : "capacity_conflict");
    }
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
  const activeByItem = claimsByItem(
    input.catalog.items,
    input.allocations,
    input.catalog.holds,
  );
  for (const pick of input.picks) {
    const shapeError = checkOnePickShape(pick, bookingsById, itemsById);
    if (shapeError !== null) return errorResult(shapeError);
  }
  const fixedByBooking = groupByBooking(input.allocations);
  const picksByBooking = groupByBooking(input.picks);
  const index = indexDemand(input.catalog, itemsById);
  for (const booking of input.bookings) {
    const check = verifyBookingPicks(
      index,
      booking,
      fixedByBooking.get(booking.listingAttendeeId) ?? [],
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
