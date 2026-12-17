// effects: pure
/** A physical item can fill a pool slot or supply a kit, but never both. */

import {
  addToTotal,
  mapBy,
  mapNotNullish,
  requiredMapValue,
  sortedNumbers,
} from "#fp";
import { finishOrder } from "#shared/graph.ts";
import {
  type RequiredAccessory,
  safeKitQuantity,
} from "#shared/stock/kit-rollup.ts";
import {
  isStockItemUsable,
  type StockItemAvailability,
} from "#shared/stock/machines.ts";

export type KitNeeds = {
  readonly directNeeds: ReadonlyMap<number, number>;
  readonly requiredFor: (itemId: number) => readonly RequiredAccessory[];
};

/** Only accessories that every usable member needs can set a lower bound. */
export const sharedPoolKitOf = (
  members: readonly (StockItemAvailability & { readonly id: number })[],
  requiredFor: KitNeeds["requiredFor"],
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
const addKit = (
  implied: Map<number, number>,
  accessories: readonly RequiredAccessory[],
  quantity: number,
) => {
  for (const { itemId, quantityRequired } of accessories) {
    safeKitQuantity(
      addToTotal(implied, itemId, quantity * quantityRequired),
      itemId,
    );
  }
};

export const kitTotals = (
  roots: ReadonlyMap<number, number>,
  requiredFor: KitNeeds["requiredFor"],
) => {
  const implied = new Map<number, number>();
  for (const [id, count] of roots)
    addKit(implied, requiredFor(id), safeKitQuantity(count, id));
  return implied;
};

/** Each slot counts once for the pool and once for the chosen member. */
const poolCounts = () => {
  const byItem = new Map<number, number>();
  const byPool = new Map<number, number>();
  return {
    byItem,
    byPool,
    countSlot(itemId: number, poolId: number, quantity: number) {
      addToTotal(byItem, itemId, quantity);
      addToTotal(byPool, poolId, quantity);
    },
  };
};

/** Credit existing stock before new picks. A surplus can never create demand. */
export const poolKitCredits = (
  input: KitNeeds & {
    readonly childrenOf: (id: number) => readonly number[];
    readonly fixedByItem: ReadonlyMap<number, number>;
    readonly itemsById: ReadonlyMap<number, { readonly poolId: number | null }>;
    readonly pickByItem?: ReadonlyMap<number, number> | undefined;
    readonly pools: ReadonlyMap<number, number>;
  },
) => {
  const {
    directNeeds,
    fixedByItem,
    itemsById,
    pickByItem,
    pools,
    requiredFor,
  } = input;
  const implied = kitTotals(directNeeds, requiredFor);
  const proposedKit = new Map<number, number>();
  const fixed = poolCounts();
  const all = poolCounts();
  const poolOf = (id: number) => {
    const { poolId } = requiredMapValue(itemsById, id);
    return poolId !== null && pools.has(poolId) ? [[id, poolId] as const] : [];
  };
  // Check only the links here. A surplus kit needs no quantity calculation.
  const parentOrder = (candidates: ReadonlyMap<number, number>) => {
    const ids = sortedNumbers([...candidates.keys()]);
    return ids.length < 2
      ? ids
      : finishOrder(ids.toReversed(), input.childrenOf).filter((id) =>
          candidates.has(id),
        );
  };
  const alreadyNeeded = (id: number) =>
    Math.max(
      directNeeds.get(id) ?? 0,
      (implied.get(id) ?? 0) + (proposedKit.get(id) ?? 0),
    ) + (all.byItem.get(id) ?? 0);
  const creditCandidate = (
    id: number,
    poolId: number,
    count: number,
    fresh: boolean,
  ) => {
    const need =
      requiredMapValue(pools, poolId) - (all.byPool.get(poolId) ?? 0);
    const held = fresh ? (fixedByItem.get(id) ?? 0) : 0;
    const take = Math.min(need, held + count - alreadyNeeded(id));
    if (take <= 0) return;
    if (!fresh) fixed.countSlot(id, poolId, take);
    all.countSlot(id, poolId, take);
    addKit(fresh ? proposedKit : implied, requiredFor(id), take);
  };
  const credit = (counts: ReadonlyMap<number, number>, fresh: boolean) => {
    const candidates = new Map(Array.from(counts.keys()).flatMap(poolOf));
    // A parent must claim its accessories before they can fill other slots.
    for (const id of parentOrder(candidates)) {
      creditCandidate(
        id,
        requiredMapValue(candidates, id),
        requiredMapValue(counts, id),
        fresh,
      );
    }
  };
  if (pools.size > 0) {
    credit(fixedByItem, false);
    if (pickByItem) credit(pickByItem, true);
  }
  return {
    fixedPoolCredited: fixed.byPool,
    fixedPoolRoots: fixed.byItem,
    implied,
    poolCredited: all.byPool,
    poolMemberRoots: all.byItem,
    proposedKit,
  };
};
