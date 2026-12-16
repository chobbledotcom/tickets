// effects: pure
/** Shared per-booking stock requirements and allocation-crediting math. */

import * as v from "valibot";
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

type CreditableAllocation = {
  readonly itemId: number;
  readonly poolId: number | null;
  readonly quantity: number;
};

export type DemandItem = StockItemCoreFields & {
  readonly poolId: number | null;
};

type DemandLink<Key extends string> = Readonly<
  { listingId: number; quantityRequired: number } & Record<Key, number>
>;

const totalByResource = sumByKey(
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
    const directNeed = expected.get(resourceKey("item", itemId));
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
        ? [{ key: resourceKey("item", itemId), quantity: toDirect }]
        : []),
      ...(poolId !== null && toPool > 0
        ? [{ key: resourceKey("pool", poolId), quantity: toPool }]
        : []),
    ]),
  );

/** Credit usable allocations to direct item requirements first (up to what the
 *  booking asked for), then credit any remainder to the item's pool. */
export const creditBookingAllocations = (
  ...args: Parameters<typeof creditBookingAllocationsByItem>
): ReadonlyMap<StockResourceKey, number> =>
  creditsToResourceMap(creditBookingAllocationsByItem(...args));

type PhysicalSupplyInput = {
  readonly allocatedDirectByItem: ReadonlyMap<number, number>;
  readonly allocatedPoolByItem: ReadonlyMap<number, number>;
  readonly demandedKeys: Pick<ReadonlySet<StockResourceKey>, "has">;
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

const accessoryAmounts = (
  accessories: readonly RequiredAccessory[],
  count: number,
  items: ReadonlyMap<number, RequirementItem>,
): StockResourceAmount[] =>
  accessories.flatMap(({ itemId, quantityRequired }) =>
    items.has(itemId)
      ? [
          {
            key: resourceKey("item", itemId),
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

export type DemandCatalog<Item extends RequirementItem = DemandItem> = {
  readonly itemLinks: readonly DemandLink<"stockItemId">[];
  readonly items: readonly Item[];
  readonly kitLinks: readonly StockKitLink[];
  readonly poolLinks: readonly DemandLink<"poolId">[];
};

const EMPTY_REQUIREMENTS: ReadonlyMap<StockResourceKey, number> = new Map();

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
  const unitRequirementsFor = (
    listingId: number,
  ): ReadonlyMap<StockResourceKey, number> => {
    const poolLinksFor = pools.get(listingId) ?? [];
    const directLinksFor = (direct.get(listingId) ?? []).flatMap((link) => {
      const root = items.get(link.stockItemId);
      return root ? [{ count: link.quantityRequired, root }] : [];
    });
    const explicit: StockResourceAmount[] = [
      ...poolLinksFor.map(
        ({ poolId, quantityRequired }): StockResourceAmount => ({
          key: resourceKey("pool", poolId),
          quantity: quantityRequired,
        }),
      ),
      ...directLinksFor.map(
        ({ count, root }): StockResourceAmount => ({
          key: resourceKey("item", root.id),
          quantity: count,
        }),
      ),
    ];
    const kitImplied: StockResourceAmount[] = [
      ...poolLinksFor.flatMap(({ poolId, quantityRequired }) =>
        accessoryAmounts(
          requiredMapValue(poolKits, poolId)(),
          quantityRequired,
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
  const listingUnits = new Map(
    [...new Set([...pools.keys(), ...direct.keys()])].map((listingId) => [
      listingId,
      once(() => unitRequirementsFor(listingId)),
    ]),
  );
  return (booking: {
    readonly listingId: number;
    readonly quantity: number;
    readonly refunded: boolean;
  }): ReadonlyMap<StockResourceKey, number> => {
    if (booking.refunded || booking.quantity <= 0) return EMPTY_REQUIREMENTS;
    const readUnit = listingUnits.get(booking.listingId);
    if (readUnit === undefined) return EMPTY_REQUIREMENTS;
    const unit = readUnit();
    return new Map(
      Array.from(unit, ([key, count]) => [
        key,
        safeKitQuantity(booking.quantity * count, parseResourceKey(key).id),
      ]),
    );
  };
};
