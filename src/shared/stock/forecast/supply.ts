// effects: pure
import type { DemandItem } from "#shared/stock/forecast/demand.ts";
import { isStockItemUsable } from "#shared/stock/machines.ts";

/** Dated orders consume their share in the demand calculation. Subtract only
 *  claims that do not appear in that day's demand. */
export const netItemCapacitiesOn = (
  items: readonly DemandItem[],
  undatedHeld: ReadonlyMap<number, number>,
  extraCustodyHeld: ReadonlyMap<number, number>,
): ReadonlyMap<number, number> =>
  new Map(
    items.map((item) => {
      const usable = isStockItemUsable(item) ? item.quantity : 0;
      const held =
        (undatedHeld.get(item.id) ?? 0) + (extraCustodyHeld.get(item.id) ?? 0);
      return [item.id, Math.max(0, usable - held)] as const;
    }),
  );

/** A tentative split of shared stock cannot prove a shortage. */
export const resourceBalance = (
  allocated: number,
  unassigned: number,
  usableSupply: number,
  provenMissing: number,
  uncertain: boolean,
) => {
  const requested = allocated + unassigned;
  const manualCheck = provenMissing === 0 && uncertain;
  const shortage = manualCheck
    ? 0
    : Math.max(0, requested - usableSupply, provenMissing);
  const needed =
    provenMissing > 0
      ? Math.max(requested, usableSupply + provenMissing)
      : requested;
  return {
    ...(manualCheck ? { manualCheck: true as const } : {}),
    allocated,
    needed,
    shortage,
    spare: Math.max(0, usableSupply - needed),
    unassigned: needed - allocated,
    usableSupply,
  };
};
