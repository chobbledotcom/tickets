// effects: pure
/** Shared per-booking stock requirements and allocation-crediting math. */

import * as v from "valibot";
import {
  groupToMap,
  mapBy,
  once,
  requiredMapValue,
  sortedNumbers,
  sumByKey,
} from "#fp";
import type {
  StockItemCoreFields,
  StockKitLink,
} from "#shared/stock/calculators.ts";
import {
  type KitNeeds,
  kitTotals,
  poolKitCredits,
  sharedPoolKitOf,
} from "#shared/stock/forecast/pool-credits.ts";
import {
  type RequiredAccessory,
  requiredKitAccessories,
  safeKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import { groupItemsByPool } from "#shared/stock/pools.ts";

export const StockResourceKindSchema = v.picklist(["item", "pool"]);
type StockResourceKind = v.InferOutput<typeof StockResourceKindSchema>;

export type StockResourceSummary = {
  readonly allocated: number;
  readonly id: number;
  readonly kind: StockResourceKind;
  readonly name: string;
};

export type StockResourceKey = `${StockResourceKind}:${number}`;

/** Build a `pool:<id>` or `item:<id>` resource key. */
export const resourceKey = (
  kind: StockResourceKind,
  id: number,
): StockResourceKey => `${kind}:${id}`;

type StockResourceAmount = {
  readonly key: StockResourceKey;
  readonly quantity: number;
};

export type DemandItem = StockItemCoreFields & {
  readonly poolId: number | null;
};

type Claim = {
  readonly quantity: number;
  readonly stockItemId: number;
};

export type DemandLink<Key extends string> = Readonly<
  { listingId: number; quantityRequired: number } & Record<Key, number>
>;

const totalByResource = sumByKey(
  (row: StockResourceAmount) => row.key,
  (row) => row.quantity,
);

type BookingCredit = StockResourceAmount & {
  readonly itemId: number;
  readonly listingAttendeeId: number;
  readonly source: "committed" | "proposed";
};

/** Parse a `pool:<id>` or `item:<id>` resource key back into kind and id. */
export const parseResourceKey = (
  key: StockResourceKey,
): { readonly id: number; readonly kind: StockResourceSummary["kind"] } => {
  const sep = key.indexOf(":");
  const kind = key.slice(0, sep) === "pool" ? "pool" : "item";
  return { id: Number(key.slice(sep + 1)), kind };
};

const quantityByItem = sumByKey(
  (row: Claim) => row.stockItemId,
  (row) => row.quantity,
);

/** Sum quantities of committed allocations whose items are known and usable. */
export const usableQuantityByItem = (
  rows: readonly Claim[],
  itemsById: ReadonlyMap<number, RequirementItem>,
): ReadonlyMap<number, number> =>
  quantityByItem(
    rows.filter(({ stockItemId }) => {
      const item = itemsById.get(stockItemId);
      return item && isStockItemUsable(item);
    }),
  );

/** Build a lazy per-root kit lookup memoized once per snapshot and filtered to
 *  items present in the catalog. */
export const lazyKitLookup = (
  catalog: Pick<DemandCatalog<RequirementItem>, "items" | "kitLinks">,
): ((itemId: number) => readonly RequiredAccessory[]) => {
  const required = requiredKitAccessories(
    catalog.kitLinks.filter((link) => link.requiredInKit),
  );
  const itemIds = new Set(catalog.items.map((item) => item.id));
  const readers = new Map(
    catalog.items.map((item) => [
      item.id,
      once(() => required(item.id).filter(({ itemId }) => itemIds.has(itemId))),
    ]),
  );
  return (itemId: number) => readers.get(itemId)?.() ?? [];
};

type PhysicalSupplyInput = {
  readonly allocatedDirectByItem: ReadonlyMap<number, number>;
  readonly allocatedPoolByItem: ReadonlyMap<number, number>;
  readonly demandedKeys: Pick<ReadonlySet<StockResourceKey>, "has">;
  readonly items: readonly DemandItem[];
  readonly netCapacityByItem: ReadonlyMap<number, number>;
  readonly unassignedDirectByItem: ReadonlyMap<number, number>;
  readonly uncreditedByItem: ReadonlyMap<number, number>;
};

const partitionOneItem = (
  item: DemandItem,
  input: PhysicalSupplyInput,
): readonly StockResourceAmount[] => {
  // A spare or refunded assignment still occupies stock on this date.
  const capacity = Math.max(
    0,
    (input.netCapacityByItem.get(item.id) ?? 0) -
      (input.uncreditedByItem.get(item.id) ?? 0),
  );
  if (capacity === 0) return [];
  const itemKey = resourceKey("item", item.id);
  if (item.poolId === null) return [{ key: itemKey, quantity: capacity }];
  const poolKey = resourceKey("pool", item.poolId);
  if (!input.demandedKeys.has(itemKey)) {
    return [{ key: poolKey, quantity: capacity }];
  }
  if (!input.demandedKeys.has(poolKey)) {
    return [{ key: itemKey, quantity: capacity }];
  }
  const directAllocated = Math.min(
    capacity,
    input.allocatedDirectByItem.get(item.id) ?? 0,
  );
  const afterDirectAlloc = capacity - directAllocated;
  const poolAllocated = Math.min(
    afterDirectAlloc,
    input.allocatedPoolByItem.get(item.id) ?? 0,
  );
  const directReserved = Math.min(
    afterDirectAlloc - poolAllocated,
    input.unassignedDirectByItem.get(item.id) ?? 0,
  );
  const itemSupply = directAllocated + directReserved;
  const poolSupply = capacity - itemSupply;
  return [
    ...(itemSupply > 0 ? [{ key: itemKey, quantity: itemSupply }] : []),
    ...(poolSupply > 0 ? [{ key: poolKey, quantity: poolSupply }] : []),
  ];
};

/** Partition each physical item's net usable capacity between its direct
 *  resource row and its pool row so no physical unit is counted twice. */
export const partitionPhysicalSupply = (
  input: PhysicalSupplyInput,
): ReadonlyMap<StockResourceKey, number> =>
  totalByResource(input.items.flatMap((item) => partitionOneItem(item, input)));

type RequirementItem = Pick<
  DemandItem,
  "id" | "poolId" | "status" | "trackingMode"
>;

/** Combine two positive numeric maps key-by-key. Drop non-positive totals. */
const combinePositiveMaps =
  (combine: (a: number, b: number) => number) =>
  <Key>(
    left: ReadonlyMap<Key, number>,
    right: ReadonlyMap<Key, number>,
  ): ReadonlyMap<Key, number> =>
    new Map(
      [...new Set([...left.keys(), ...right.keys()])].flatMap((key) => {
        const value = combine(left.get(key) ?? 0, right.get(key) ?? 0);
        return value > 0 ? [[key, value] as const] : [];
      }),
    );

const mergeMaxByKey = combinePositiveMaps(Math.max);
export const mergeItemCounts = combinePositiveMaps((a, b) => a + b);
export const subtractItemCounts = combinePositiveMaps((a, b) => a - b);

export type DemandCatalog<Item extends RequirementItem = DemandItem> = {
  readonly itemLinks: readonly DemandLink<"stockItemId">[];
  readonly items: readonly Item[];
  readonly kitLinks: readonly StockKitLink[];
  readonly poolLinks: readonly DemandLink<"poolId">[];
};

export type DemandBooking = {
  readonly listingAttendeeId: number;
  readonly listingId: number;
  readonly quantity: number;
  readonly refunded: boolean;
};

type CoverageBasis =
  | { readonly kind: "committed" }
  | { readonly kind: "proposed"; readonly picks: readonly Claim[] };

export type DemandIndex = {
  readonly childrenOf: (itemId: number) => readonly number[];
  readonly direct: ReadonlyMap<number, readonly DemandLink<"stockItemId">[]>;
  readonly itemsById: ReadonlyMap<number, RequirementItem>;
  readonly minimumFor: KitNeeds["requiredFor"];
  readonly pools: ReadonlyMap<number, readonly DemandLink<"poolId">[]>;
  readonly requiredFor: KitNeeds["requiredFor"];
};

/** Do not expand a pool until an order needs its shared minimum. */
export const indexDemand = (
  catalog: DemandCatalog<RequirementItem>,
  itemsById: ReadonlyMap<number, RequirementItem>,
  requiredFor = lazyKitLookup(catalog),
): DemandIndex => {
  const members = once(() => groupItemsByPool(catalog.items));
  const minima = mapBy("poolId", ({ poolId }: DemandLink<"poolId">) =>
    once(() => sharedPoolKitOf(members().get(poolId) ?? [], requiredFor)),
  )(catalog.poolLinks);
  const children = once(() =>
    groupToMap(
      (link: StockKitLink) => link.parentItemId,
      (link) => link.accessoryItemId,
    )(catalog.kitLinks.filter((link) => link.requiredInKit)),
  );
  const directLinks = catalog.itemLinks.filter((link) =>
    itemsById.has(link.stockItemId),
  );
  return {
    childrenOf: (id) => sortedNumbers(children().get(id) ?? []),
    direct: Map.groupBy(directLinks, (link) => link.listingId),
    itemsById,
    minimumFor: (id) => requiredMapValue(minima, id)(),
    pools: Map.groupBy(catalog.poolLinks, (link) => link.listingId),
    requiredFor,
  };
};

const scaleLinks = <Key extends "poolId" | "stockItemId">(
  key: Key,
  links: ReadonlyMap<number, readonly DemandLink<Key>[]>,
  booking: DemandBooking,
): ReadonlyMap<number, number> => {
  if (booking.refunded || booking.quantity <= 0) return new Map();
  return sumByKey(
    (link: DemandLink<Key>) => link[key],
    (link) =>
      safeKitQuantity(booking.quantity * link.quantityRequired, link[key]),
  )(links.get(booking.listingId) ?? []);
};

/** A direct link can cover a kit need. A pool slot needs its own unit. */
export const exactTotals = (
  direct: ReadonlyMap<number, number>,
  poolMemberRoots: ReadonlyMap<number, number>,
  implied: ReadonlyMap<number, number>,
) => {
  const totals = mergeItemCounts(
    poolMemberRoots,
    mergeMaxByKey(direct, implied),
  );
  for (const [id, total] of totals) safeKitQuantity(total, id);
  return totals;
};

const resourceRequirements = (
  direct: ReadonlyMap<number, number>,
  pools: ReadonlyMap<number, number>,
  implied: ReadonlyMap<number, number>,
  unresolved: ReadonlyMap<number, number>,
  minimumFor: KitNeeds["requiredFor"],
): ReadonlyMap<StockResourceKey, number> => {
  const kitNeeds =
    unresolved.size === 0
      ? implied
      : mergeItemCounts(implied, kitTotals(unresolved, minimumFor));
  const items = mergeMaxByKey(direct, kitNeeds);
  const entries = (
    kind: StockResourceKind,
    counts: ReadonlyMap<number, number>,
  ) =>
    Array.from(
      counts,
      ([id, quantity]) =>
        [resourceKey(kind, id), safeKitQuantity(quantity, id)] as const,
    );
  return new Map([...entries("pool", pools), ...entries("item", items)]);
};

export type FixedCoverage = {
  readonly fixedByItem: ReadonlyMap<number, number>;
  readonly fixedPoolRoots: ReadonlyMap<number, number>;
};

type CoverageClaims = FixedCoverage & {
  readonly pickByItem: ReadonlyMap<number, number>;
  readonly poolMemberRoots: ReadonlyMap<number, number>;
};

const creditsOf = (
  index: DemandIndex,
  listingAttendeeId: number,
  claims: CoverageClaims,
  requirements: ReadonlyMap<StockResourceKey, number>,
  committedLimit: (id: number, count: number) => number,
): readonly BookingCredit[] => {
  const { fixedByItem, fixedPoolRoots, pickByItem, poolMemberRoots } = claims;
  const ids = sortedNumbers([...fixedByItem.keys(), ...pickByItem.keys()]);
  return ids.flatMap((itemId) => {
    const itemKey = resourceKey("item", itemId);
    const need = requirements.get(itemKey) ?? 0;
    const fixedPool = fixedPoolRoots.get(itemId) ?? 0;
    const pickedPool = (poolMemberRoots.get(itemId) ?? 0) - fixedPool;
    const available = (fixedByItem.get(itemId) ?? 0) - fixedPool;
    const fixedItem = committedLimit(itemId, Math.min(need, available));
    const pickedItem = Math.min(
      need - fixedItem,
      available - fixedItem + (pickByItem.get(itemId) ?? 0) - pickedPool,
    );
    const credit = (
      key: StockResourceKey,
      quantity: number,
      source: BookingCredit["source"],
    ) =>
      quantity > 0
        ? [{ itemId, key, listingAttendeeId, quantity, source }]
        : [];
    const direct = [
      ...credit(itemKey, fixedItem, "committed"),
      ...credit(itemKey, pickedItem, "proposed"),
    ];
    const { poolId } = requiredMapValue(index.itemsById, itemId);
    if (poolId === null) return direct;
    const poolKey = resourceKey("pool", poolId);
    return [
      ...direct,
      ...credit(poolKey, fixedPool, "committed"),
      ...credit(poolKey, pickedPool, "proposed"),
    ];
  });
};

/** Resolve fixed roots before proposals. The planner needs exact counts only.
 * The display also needs the minimum kit for each unresolved pool slot. */
export const coverBooking = (
  index: DemandIndex,
  booking: DemandBooking,
  fixedClaims: readonly Claim[],
  basis: CoverageBasis,
) => {
  const direct = scaleLinks("stockItemId", index.direct, booking);
  const pools = scaleLinks("poolId", index.pools, booking);
  const fixedByItem = usableQuantityByItem(fixedClaims, index.itemsById);
  const pickByItem =
    basis.kind === "proposed"
      ? quantityByItem(basis.picks)
      : new Map<number, number>();
  const {
    fixedPoolCredited,
    fixedPoolRoots,
    implied: fixedKit,
    poolCredited,
    poolMemberRoots,
    proposedKit,
  } = poolKitCredits({
    childrenOf: index.childrenOf,
    directNeeds: direct,
    fixedByItem,
    itemsById: index.itemsById,
    pickByItem: basis.kind === "proposed" ? pickByItem : undefined,
    pools,
    requiredFor: index.requiredFor,
  });
  const implied = proposedKit.size
    ? mergeItemCounts(fixedKit, proposedKit)
    : fixedKit;
  // A proposal can use a spare unit, but cannot increase Assigned.
  const committedNeeds = once(() =>
    resourceRequirements(
      direct,
      pools,
      fixedKit,
      subtractItemCounts(pools, fixedPoolCredited),
      index.minimumFor,
    ),
  );
  const committedLimit = (id: number, count: number) => {
    if (
      !proposedKit.has(id) ||
      count <= Math.max(direct.get(id) ?? 0, fixedKit.get(id) ?? 0)
    ) {
      return count;
    }
    return Math.min(count, committedNeeds().get(resourceKey("item", id)) ?? 0);
  };
  const unresolvedPools = subtractItemCounts(pools, poolCredited);
  const requirements = once(() =>
    resourceRequirements(
      direct,
      pools,
      implied,
      unresolvedPools,
      index.minimumFor,
    ),
  );
  const credits = once(() =>
    creditsOf(
      index,
      booking.listingAttendeeId,
      { fixedByItem, fixedPoolRoots, pickByItem, poolMemberRoots },
      requirements(),
      committedLimit,
    ),
  );
  const committed = once(() =>
    credits().filter((row) => row.source === "committed"),
  );
  const allocated = once(() => totalByResource(committed()));
  return {
    get allocated() {
      return allocated();
    },
    get credits() {
      return credits();
    },
    direct,
    get exact() {
      return exactTotals(direct, poolMemberRoots, implied);
    },
    fixedByItem,
    fixedPoolRoots,
    get outstanding() {
      return subtractItemCounts(requirements(), allocated());
    },
    pickByItem,
    get remDirect() {
      const remaining = subtractItemCounts(direct, fixedByItem);
      return pickByItem.size
        ? subtractItemCounts(remaining, pickByItem)
        : remaining;
    },
    get requirements() {
      return requirements();
    },
    get uncreditedByItem() {
      const credited = sumByKey(
        (row: BookingCredit) => row.itemId,
        (row) => row.quantity,
      )(credits());
      return subtractItemCounts(quantityByItem(fixedClaims), credited);
    },
    unresolvedPools,
    get unusableClaims() {
      return fixedClaims.filter(
        ({ stockItemId }) =>
          index.itemsById.has(stockItemId) && !fixedByItem.has(stockItemId),
      );
    },
  };
};
