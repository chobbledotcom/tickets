// effects: pure
/** Canonical review facts and replay comparison for one group. */

import { pick } from "@std/collections/pick";
import type { DemandLink } from "#shared/stock/forecast/demand.ts";
import { holdWindow } from "#shared/stock/holds.ts";
import {
  type PlanReviewFacts,
  type ProposedPick,
  sortProposedPicks,
} from "#shared/stock/plan/result.ts";
import {
  type PlanCatalog,
  type PlanSnapshotInput,
  sortById,
} from "#shared/stock/plan/verify.ts";

const sortPairs = <Row>(
  rows: readonly Row[],
  first: (row: Row) => number,
  second: (row: Row) => number,
): readonly Row[] =>
  rows.toSorted((a, b) => first(a) - first(b) || second(a) - second(b));

const listingLinksFor = <
  TargetKey extends "poolId" | "stockItemId",
  Row extends DemandLink<TargetKey>,
>(
  rows: readonly Row[],
  listingIds: ReadonlySet<number>,
  targetKey: TargetKey,
): readonly Pick<Row, "listingId" | "quantityRequired" | TargetKey>[] =>
  sortPairs(
    rows.filter((row) => listingIds.has(row.listingId)),
    (row) => row.listingId,
    (row) => row[targetKey],
  ).map((row) =>
    pick<Row, "listingId" | "quantityRequired" | TargetKey>(row, [
      "listingId",
      "quantityRequired",
      targetKey,
    ]),
  );

/** Collect all kit link descendants reachable from `rootIds` (including
 *  optional links so toggling `requiredInKit` is caught on approval). */
const collectReachableKitLinks = (
  rootIds: ReadonlySet<number>,
  kitLinks: PlanCatalog["kitLinks"],
): {
  readonly itemIds: ReadonlySet<number>;
  readonly links: PlanCatalog["kitLinks"];
} => {
  const byParent = Map.groupBy(kitLinks, (link) => link.parentItemId);
  const expand = (
    frontier: readonly number[],
    seen: ReadonlySet<number>,
  ): ReadonlySet<number> => {
    if (frontier.length === 0) return seen;
    const next = frontier
      .flatMap((id) => (byParent.get(id) ?? []).map((l) => l.accessoryItemId))
      .filter((id) => !seen.has(id));
    const uniqueNext = [...new Set(next)];
    // recursion-ignore: bounded by finite acyclic stock_item_accessories graph
    return expand(uniqueNext, new Set([...seen, ...uniqueNext]));
  };
  const itemIds = expand([...rootIds], new Set(rootIds));
  const links = kitLinks.filter((link) => itemIds.has(link.parentItemId));
  return { itemIds, links };
};

/** Build canonical stable-ID review facts scoped to one planning group. */
export const buildGroupReviewFacts = (
  input: PlanSnapshotInput,
): PlanReviewFacts => {
  const bookingIds = new Set(input.bookings.map((b) => b.listingAttendeeId));
  const listingIds = new Set(input.bookings.map((b) => b.listingId));
  const itemLinks = listingLinksFor(
    input.catalog.itemLinks,
    listingIds,
    "stockItemId",
  );
  const poolLinks = listingLinksFor(
    input.catalog.poolLinks,
    listingIds,
    "poolId",
  );
  const poolIds = new Set(poolLinks.map((l) => l.poolId));
  const rootIds = new Set([
    ...itemLinks.map((l) => l.stockItemId),
    ...input.catalog.items
      .filter((i) => i.poolId !== null && poolIds.has(i.poolId))
      .map((i) => i.id),
    ...input.allocations
      .filter((a) => bookingIds.has(a.listingAttendeeId))
      .map((a) => a.stockItemId),
  ]);
  const reachable = collectReachableKitLinks(rootIds, input.catalog.kitLinks);
  const items = sortById(
    input.catalog.items.filter((item) => reachable.itemIds.has(item.id)),
  ).map((item) => ({
    ...pick(item, [
      "id",
      "poolId",
      "quantity",
      "sku",
      "status",
      "trackingMode",
    ]),
    revision: item.revision ?? 1,
  }));
  const kitLinks = sortPairs(
    reachable.links,
    (k) => k.parentItemId,
    (k) => k.accessoryItemId,
  ).map((k) =>
    pick(k, [
      "accessoryItemId",
      "parentItemId",
      "quantityRequired",
      "requiredInKit",
    ]),
  );
  const allocations = input.allocations
    .filter(
      (a) =>
        reachable.itemIds.has(a.stockItemId) ||
        bookingIds.has(a.listingAttendeeId),
    )
    .toSorted(
      (a, b) =>
        (a.id ?? 0) - (b.id ?? 0) ||
        a.listingAttendeeId - b.listingAttendeeId ||
        a.stockItemId - b.stockItemId,
    )
    .map((a, index) => ({
      ...pick(a, [
        "listingAttendeeId",
        "quantity",
        "status",
        "stockItemId",
        "window",
      ]),
      id: a.id ?? index + 1,
      revision: a.revision ?? 1,
    }));
  const bookings = input.bookings
    .toSorted((a, b) => a.listingAttendeeId - b.listingAttendeeId)
    .map((b) =>
      pick(b, [
        "attendeeId",
        "listingAttendeeId",
        "listingId",
        "quantity",
        "refunded",
        "window",
      ]),
    );
  return {
    allocations,
    bookings,
    holds: (input.catalog.holds ?? [])
      .filter((hold) => reachable.itemIds.has(hold.stockItemId))
      .map((hold) => ({
        quantity: hold.quantity,
        stockItemId: hold.stockItemId,
        window: holdWindow(hold),
      })),
    itemLinks,
    items,
    kitLinks,
    poolLinks,
    today: input.today,
  };
};

/** Compare two proposed pick lists ignoring input order. */
export const canonicalPicksEqual = (
  left: readonly ProposedPick[],
  right: readonly ProposedPick[],
): boolean => {
  if (left.length !== right.length) return false;
  const a = sortProposedPicks(left);
  const b = sortProposedPicks(right);
  return a.every(
    (entry, index) =>
      entry.listingAttendeeId === b[index]?.listingAttendeeId &&
      entry.stockItemId === b[index]?.stockItemId &&
      entry.quantity === b[index]?.quantity,
  );
};
