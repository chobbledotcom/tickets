// effects: pure
/** Shared per-booking stock requirements and allocation-crediting math. */

import {
  mapBy,
  mapNotNullish,
  once,
  requiredMapValue,
  sumByKey,
  sumOf,
} from "#fp";
import { firstOf } from "#shared/required-value.ts";
import type {
  StockItemCoreFields,
  StockKitLink,
} from "#shared/stock/calculators.ts";
import {
  requiredKitAccessories,
  safeKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";
import { groupItemsByPool } from "#shared/stock/pools.ts";

export type StockResourceSummary = {
  readonly allocated: number;
  readonly id: number;
  readonly kind: "item" | "pool";
  readonly name: string;
};

export type StockResourceKey = `${StockResourceSummary["kind"]}:${number}`;

export type StockResourceAmount = {
  readonly key: StockResourceKey;
  readonly quantity: number;
};

export type CreditableAllocation = {
  readonly itemId: number;
  readonly poolId: number | null;
  readonly quantity: number;
};

export type DemandItem = StockItemCoreFields & {
  readonly poolId: number | null;
};

export type DemandLink<Key extends string> = Readonly<
  { listingId: number; quantityRequired: number } & Record<Key, number>
>;

export const totalByResource = sumByKey(
  (row: StockResourceAmount) => row.key,
  (row) => row.quantity,
);

export type CreditedItemAllocation = {
  readonly itemId: number;
  readonly poolId: number | null;
  readonly toDirect: number;
  readonly toPool: number;
};

/** Parse a `pool:<id>` or `item:<id>` resource key back into kind and id. */
export const parseResourceKey = (
  key: StockResourceKey,
): { readonly id: number; readonly kind: StockResourceSummary["kind"] } => {
  const sep = key.indexOf(":");
  const kind = key.slice(0, sep) === "pool" ? "pool" : "item";
  return { id: Number(key.slice(sep + 1)), kind };
};

/** Convert an item allocation into a creditable entry only when the item is usable. */
export const creditableAllocationOf = (
  item: Pick<DemandItem, "id" | "poolId" | "status" | "trackingMode">,
  quantity: number,
): readonly CreditableAllocation[] =>
  isStockItemUsable(item)
    ? [{ itemId: item.id, poolId: item.poolId, quantity }]
    : [];

/** Split usable allocations per physical item into direct-item credits
 *  (up to what the booking asked for directly) and pool credits. */
export const creditBookingAllocationsByItem = (
  expected: ReadonlyMap<StockResourceKey, number>,
  usableAllocations: readonly CreditableAllocation[],
): readonly CreditedItemAllocation[] => {
  const byItem = Map.groupBy(usableAllocations, (row) => row.itemId);
  return [...byItem.entries()].map(([itemId, rows]) => {
    const [first] = firstOf(rows, `Empty allocation group for item ${itemId}`);
    const quantity = sumOf((row: CreditableAllocation) => row.quantity)(rows);
    if (first.poolId === null) {
      return { itemId, poolId: null, toDirect: quantity, toPool: 0 };
    }
    const directNeed = expected.get(`item:${itemId}`);
    if (directNeed === undefined) {
      return { itemId, poolId: first.poolId, toDirect: 0, toPool: quantity };
    }
    const toDirect = Math.min(quantity, directNeed);
    return {
      itemId,
      poolId: first.poolId,
      toDirect,
      toPool: quantity - toDirect,
    };
  });
};

/** Aggregate per-item direct/pool credits into one resource total map. */
export const creditsToResourceMap = (
  creditedByItem: readonly CreditedItemAllocation[],
): ReadonlyMap<StockResourceKey, number> =>
  totalByResource(
    creditedByItem.flatMap(({ itemId, poolId, toDirect, toPool }) => [
      ...(toDirect > 0
        ? [{ key: `item:${itemId}` as const, quantity: toDirect }]
        : []),
      ...(poolId !== null && toPool > 0
        ? [{ key: `pool:${poolId}` as const, quantity: toPool }]
        : []),
    ]),
  );

/** Credit usable allocations to direct item requirements first (up to what the
 *  booking asked for), then credit any remainder to the item's pool. */
export const creditBookingAllocations = (
  ...args: Parameters<typeof creditBookingAllocationsByItem>
): ReadonlyMap<StockResourceKey, number> =>
  creditsToResourceMap(creditBookingAllocationsByItem(...args));

export type PhysicalSupplyInput = {
  readonly allocatedDirectByItem: ReadonlyMap<number, number>;
  readonly allocatedPoolByItem: ReadonlyMap<number, number>;
  readonly demandedKeys: ReadonlySet<StockResourceKey>;
  readonly items: readonly DemandItem[];
  readonly netCapacityByItem: ReadonlyMap<number, number>;
  readonly unassignedDirectByItem: ReadonlyMap<number, number>;
};

const partitionOneItem = (
  item: DemandItem,
  input: PhysicalSupplyInput,
): readonly StockResourceAmount[] => {
  const capacity = input.netCapacityByItem.get(item.id) ?? 0;
  if (capacity === 0) return [];
  const itemKey: StockResourceKey = `item:${item.id}`;
  if (item.poolId === null) return [{ key: itemKey, quantity: capacity }];
  const poolKey: StockResourceKey = `pool:${item.poolId}`;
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

type RequiredAccessory = {
  readonly itemId: number;
  readonly quantityRequired: number;
};

const accessoryAmounts = (
  accessories: readonly RequiredAccessory[],
  count: number,
  items: ReadonlyMap<number, RequirementItem>,
): StockResourceAmount[] =>
  accessories.flatMap(({ itemId, quantityRequired }) =>
    items.has(itemId)
      ? [
          {
            key: `item:${itemId}` as const,
            quantity: safeKitQuantity(count * quantityRequired, itemId),
          },
        ]
      : [],
  );

/** Accessories required by every usable member of a pool (using the smallest
 *  shared quantity across those usable members). */
const sharedPoolKitOf = (
  members: readonly RequirementItem[],
  requiredFor: (itemId: number) => readonly RequiredAccessory[],
): readonly RequiredAccessory[] => {
  const [first, ...rest] = members.filter(isStockItemUsable);
  if (first === undefined) return [];
  const firstKit = requiredFor(first.id);
  if (firstKit.length === 0) return [];
  const restMaps = rest.map((member) =>
    mapBy(
      "itemId",
      (row: RequiredAccessory) => row.quantityRequired,
    )(requiredFor(member.id)),
  );
  return mapNotNullish(({ itemId, quantityRequired }: RequiredAccessory) => {
    const counts = mapNotNullish((kit: ReadonlyMap<number, number>) =>
      kit.get(itemId),
    )(restMaps);
    if (counts.length < restMaps.length) return null;
    return {
      itemId,
      quantityRequired: Math.min(quantityRequired, ...counts),
    };
  })(firstKit);
};

const mergeMaxByKey = (
  left: ReadonlyMap<StockResourceKey, number>,
  right: ReadonlyMap<StockResourceKey, number>,
): ReadonlyMap<StockResourceKey, number> =>
  new Map(
    [...new Set([...left.keys(), ...right.keys()])].map((key) => [
      key,
      Math.max(left.get(key) ?? 0, right.get(key) ?? 0),
    ]),
  );

export type DemandCatalog<Item extends RequirementItem = DemandItem> =
  Readonly<{
    itemLinks: readonly DemandLink<"stockItemId">[];
    items: readonly Item[];
    kitLinks: readonly StockKitLink[];
    poolLinks: readonly DemandLink<"poolId">[];
  }>;

/** Listings that share a kit or pool share its expansion. An accessory linked
 *  both directly on the listing and inside a linked kit takes the larger count
 *  rather than double-counting. */
export const bookingRequirementsOf = (
  input: DemandCatalog<RequirementItem>,
  items: ReadonlyMap<number, RequirementItem>,
) => {
  const required = requiredKitAccessories(input.kitLinks);
  const membersByPool = groupItemsByPool(input.items);
  const kits = mapBy(
    "stockItemId",
    ({ stockItemId }: DemandLink<"stockItemId">) =>
      once(() => required(stockItemId)),
  )(input.itemLinks);
  const poolKits = mapBy("poolId", ({ poolId }: DemandLink<"poolId">) =>
    once(() => sharedPoolKitOf(membersByPool.get(poolId) ?? [], required)),
  )(input.poolLinks);
  const pools = Map.groupBy(input.poolLinks, (link) => link.listingId);
  const direct = Map.groupBy(input.itemLinks, (link) => link.listingId);
  return (booking: {
    readonly listingId: number;
    readonly quantity: number;
    readonly refunded: boolean;
  }): ReadonlyMap<StockResourceKey, number> => {
    if (booking.refunded || booking.quantity <= 0) return new Map();
    const { listingId, quantity } = booking;
    const poolLinksFor = pools.get(listingId) ?? [];
    const directLinksFor = (direct.get(listingId) ?? []).flatMap((link) => {
      const root = items.get(link.stockItemId);
      return root
        ? [
            {
              count: safeKitQuantity(quantity * link.quantityRequired, root.id),
              root,
            },
          ]
        : [];
    });
    const explicit: StockResourceAmount[] = [
      ...poolLinksFor.map(
        (link): StockResourceAmount => ({
          key: `pool:${link.poolId}`,
          quantity: quantity * link.quantityRequired,
        }),
      ),
      ...directLinksFor.map(
        ({ count, root }): StockResourceAmount => ({
          key: `item:${root.id}`,
          quantity: count,
        }),
      ),
    ];
    const kitImplied: StockResourceAmount[] = [
      ...poolLinksFor.flatMap((link) =>
        accessoryAmounts(
          requiredMapValue(poolKits, link.poolId)(),
          quantity * link.quantityRequired,
          items,
        ),
      ),
      ...directLinksFor.flatMap(({ count, root }) =>
        accessoryAmounts(requiredMapValue(kits, root.id)(), count, items),
      ),
    ];
    const implied = totalByResource(kitImplied);
    for (const [key, count] of implied)
      safeKitQuantity(count, parseResourceKey(key).id);
    return mergeMaxByKey(totalByResource(explicit), implied);
  };
};
