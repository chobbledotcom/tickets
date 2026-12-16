// effects: pure
/** Canonical plan-review snapshot construction, diffing, and pick comparison. */

import { pick } from "@std/collections/pick";
import { requireValue } from "#shared/required-value.ts";
import {
  type PlanChangeDiff,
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
  Row extends {
    readonly listingId: number;
    readonly quantityRequired: number;
  } & Readonly<Record<TargetKey, number>>,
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
    ...pick(item, ["id", "poolId", "quantity", "status", "trackingMode"]),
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
      ...pick(a, ["listingAttendeeId", "quantity", "status", "stockItemId"]),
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
    itemLinks,
    items,
    kitLinks,
    poolLinks,
    today: input.today,
  };
};

const indexByKey = <Row>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
): ReadonlyMap<string, Row> =>
  new Map(rows.map((row) => [keyOf(row), row] as const));

type DiffByKeySpec<Row> = {
  readonly keyOf: (row: Row) => string;
  readonly kind: PlanChangeDiff["kind"];
  readonly labelOf: (row: Row) => string;
  readonly tupleOf: (row: Row) => string;
};

const diffByKey =
  <Row>({ keyOf, kind, labelOf, tupleOf }: DiffByKeySpec<Row>) =>
  (
    reviewed: readonly Row[],
    live: readonly Row[],
  ): readonly PlanChangeDiff[] => {
    const left = indexByKey(reviewed, keyOf);
    const right = indexByKey(live, keyOf);
    const allKeys = [...new Set([...left.keys(), ...right.keys()])].toSorted();
    return allKeys.flatMap((key): readonly PlanChangeDiff[] => {
      const a = left.get(key);
      const b = right.get(key);
      if (a === undefined) {
        return [{ detail: labelOf(requireValue(b, "Missing live row")), kind }];
      }
      if (b === undefined) return [{ detail: labelOf(a), kind }];
      return tupleOf(a) === tupleOf(b) ? [] : [{ detail: labelOf(b), kind }];
    });
  };

const diffStatusRows = <
  Row extends {
    readonly id: number;
    readonly quantity: number;
    readonly revision: number;
    readonly status: string;
  },
>(
  extraOf: (row: Row) => string,
  labelOf: (row: Row) => string,
  kind: PlanChangeDiff["kind"],
) =>
  diffByKey<Row>({
    keyOf: (row) => String(row.id),
    kind,
    labelOf: (row) => `${labelOf(row)} (${row.status}, qty ${row.quantity})`,
    tupleOf: (row) =>
      `${extraOf(row)}:${row.quantity}:${row.revision}:${row.status}`,
  });

const diffListingLinks = <
  Row extends { readonly listingId: number; readonly quantityRequired: number },
>(
  targetIdOf: (row: Row) => number,
  targetLabelOf: (id: number) => string,
) =>
  diffByKey<Row>({
    keyOf: (l) => `${l.listingId}:${targetIdOf(l)}`,
    kind: "link_changed",
    labelOf: (l) =>
      `listing #${l.listingId} -> ${targetLabelOf(targetIdOf(l))}`,
    tupleOf: (l) => String(l.quantityRequired),
  });

const windowText = (w: PlanReviewFacts["bookings"][number]["window"]): string =>
  `${w.startDay}..${w.endDay}`;

/** Compare reviewed plan facts against freshly rebuilt live facts, returning
 *  exact drift differences (empty list means exact canonical match). */
export const diffPlanReviewFacts = (
  reviewed: PlanReviewFacts,
  live: PlanReviewFacts,
  skuByItemId?: ReadonlyMap<number, string>,
): readonly PlanChangeDiff[] => {
  const itemLabel = (id: number) => skuByItemId?.get(id) ?? `#${id}`;
  const todayDiff: readonly PlanChangeDiff[] =
    reviewed.today === live.today
      ? []
      : [
          {
            detail: `${reviewed.today} -> ${live.today}`,
            kind: "today_changed",
          },
        ];
  return [
    ...todayDiff,
    ...diffStatusRows<PlanReviewFacts["items"][number]>(
      (i) => `${i.poolId ?? 0}:${i.trackingMode}`,
      (i) => itemLabel(i.id),
      "item_changed",
    )(reviewed.items, live.items),
    ...diffByKey<PlanReviewFacts["bookings"][number]>({
      keyOf: (b) => String(b.listingAttendeeId),
      kind: "booking_changed",
      labelOf: (b) =>
        `#${b.listingAttendeeId} (${windowText(b.window)}, qty ${b.quantity})`,
      tupleOf: (b) =>
        `${b.attendeeId}:${b.listingId}:${b.quantity}:${b.refunded ? 1 : 0}:${windowText(b.window)}`,
    })(reviewed.bookings, live.bookings),
    ...diffStatusRows<PlanReviewFacts["allocations"][number]>(
      (a) => `${a.listingAttendeeId}:${a.stockItemId}`,
      (a) => itemLabel(a.stockItemId),
      "allocation_changed",
    )(reviewed.allocations, live.allocations),
    ...diffListingLinks<PlanReviewFacts["itemLinks"][number]>(
      (l) => l.stockItemId,
      itemLabel,
    )(reviewed.itemLinks, live.itemLinks),
    ...diffListingLinks<PlanReviewFacts["poolLinks"][number]>(
      (l) => l.poolId,
      (id) => `pool #${id}`,
    )(reviewed.poolLinks, live.poolLinks),
    ...diffByKey<PlanReviewFacts["kitLinks"][number]>({
      keyOf: (k) => `${k.parentItemId}:${k.accessoryItemId}`,
      kind: "link_changed",
      labelOf: (k) =>
        `${itemLabel(k.parentItemId)} -> ${itemLabel(k.accessoryItemId)}`,
      tupleOf: (k) => `${k.quantityRequired}:${k.requiredInKit ? 1 : 0}`,
    })(reviewed.kitLinks, live.kitLinks),
  ];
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
