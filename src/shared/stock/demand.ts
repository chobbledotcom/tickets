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
import { requiredKitAccessories } from "#shared/stock/kit-rollup.ts";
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

/** Credit usable allocations to direct item requirements first (up to what the
 *  booking asked for), then credit any remainder to the item's pool. */
export const creditBookingAllocations = (
  expected: ReadonlyMap<StockResourceKey, number>,
  usableAllocations: readonly CreditableAllocation[],
): ReadonlyMap<StockResourceKey, number> => {
  const byItem = Map.groupBy(usableAllocations, (row) => row.itemId);
  const credited: StockResourceAmount[] = [...byItem.entries()].flatMap(
    ([itemId, rows]) => {
      const [first] = firstOf(
        rows,
        `Empty allocation group for item ${itemId}`,
      );
      const quantity = sumOf((row: CreditableAllocation) => row.quantity)(rows);
      const directKey: StockResourceKey = `item:${itemId}`;
      const poolKey: StockResourceKey | null =
        first.poolId === null ? null : `pool:${first.poolId}`;
      const directNeed = expected.get(directKey);
      if (directNeed === undefined) {
        return [{ key: poolKey ?? directKey, quantity }];
      }
      if (poolKey === null) {
        return [{ key: directKey, quantity }];
      }
      const toDirect = Math.min(quantity, directNeed);
      const remainder = quantity - toDirect;
      return remainder > 0
        ? [
            { key: directKey, quantity: toDirect },
            { key: poolKey, quantity: remainder },
          ]
        : [{ key: directKey, quantity: toDirect }];
    },
  );
  return totalByResource(credited);
};

type RequiredAccessory = {
  readonly itemId: number;
  readonly quantityRequired: number;
};

const accessoryAmounts = (
  accessories: readonly RequiredAccessory[],
  count: number,
  items: ReadonlyMap<number, DemandItem>,
): StockResourceAmount[] =>
  accessories.flatMap(({ itemId, quantityRequired }) =>
    items.has(itemId)
      ? [{ key: `item:${itemId}` as const, quantity: count * quantityRequired }]
      : [],
  );

/** Accessories required by every usable member of a pool (using the smallest
 *  shared quantity across those usable members). */
const sharedPoolKitOf = (
  members: readonly DemandItem[],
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

export type DemandCatalog = Readonly<{
  itemLinks: readonly DemandLink<"stockItemId">[];
  items: readonly DemandItem[];
  kitLinks: readonly StockKitLink[];
  poolLinks: readonly DemandLink<"poolId">[];
}>;

/** Listings that share a kit or pool share its expansion. An accessory linked
 *  both directly on the listing and inside a linked kit takes the larger count
 *  rather than double-counting. */
export const bookingRequirementsOf = (
  input: DemandCatalog,
  items: ReadonlyMap<number, DemandItem>,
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
      return root ? [{ count: quantity * link.quantityRequired, root }] : [];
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
    return mergeMaxByKey(
      totalByResource(explicit),
      totalByResource(kitImplied),
    );
  };
};
