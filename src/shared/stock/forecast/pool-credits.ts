// effects: pure
/** A physical item can fill a pool slot or supply a kit, but never both. */

import { addToTotal, requiredMapValue, sortedNumbers } from "#fp";
import { finishOrder } from "#shared/graph.ts";
import {
  type RequiredAccessory,
  safeKitQuantity,
} from "#shared/stock/kit-rollup.ts";

export type KitNeeds = {
  readonly directNeeds: ReadonlyMap<number, number>;
  readonly requiredFor: (itemId: number) => readonly RequiredAccessory[];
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

/** Credit existing stock before new picks. A surplus can never create demand. */
export const poolKitCredits = (
  input: KitNeeds & {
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
  const fixedPoolRoots = new Map<number, number>();
  const poolMemberRoots = new Map<number, number>();
  const poolCredited = new Map<number, number>();
  const poolOf = (id: number) => {
    const { poolId } = requiredMapValue(itemsById, id);
    return poolId !== null && pools.has(poolId) ? [[id, poolId] as const] : [];
  };
  const parentOrder = (candidates: ReadonlyMap<number, number>) =>
    finishOrder(sortedNumbers([...candidates.keys()]).toReversed(), (id) =>
      requiredFor(id).flatMap(({ itemId }) =>
        candidates.has(itemId) ? [itemId] : [],
      ),
    );
  const alreadyNeeded = (id: number) =>
    Math.max(directNeeds.get(id) ?? 0, implied.get(id) ?? 0) +
    (poolMemberRoots.get(id) ?? 0);
  const creditCandidate = (
    id: number,
    poolId: number,
    count: number,
    fresh: boolean,
  ) => {
    const need =
      requiredMapValue(pools, poolId) - (poolCredited.get(poolId) ?? 0);
    const held = fresh ? (fixedByItem.get(id) ?? 0) : 0;
    const take = Math.min(need, held + count - alreadyNeeded(id));
    if (take <= 0) return;
    addToTotal(poolCredited, poolId, take);
    if (!fresh) addToTotal(fixedPoolRoots, id, take);
    addToTotal(poolMemberRoots, id, take);
    addKit(implied, requiredFor(id), take);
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
  return { fixedPoolRoots, implied, poolCredited, poolMemberRoots };
};
