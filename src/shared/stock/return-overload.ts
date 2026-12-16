// effects: pure
/** Before/after location overload checks shared by moves and stock returns. */

import { distinctBy } from "@std/collections/distinct-by";
import { byId, compact, mapNotNullish, requiredMapValue } from "#fp";
import { t } from "#i18n";
import { parentChain } from "#shared/graph.ts";
import {
  type LocationCapacity,
  locationCapacities,
  type StockCapacityLocation,
  type StockKitLink,
  type StockPhysicalItem,
} from "#shared/stock/calculators.ts";
import { formatVolumeCm3, formatWeightG } from "#shared/stock/format.ts";

/** Whether moving or returning stock newly exceeds or pushes a location further
 *  over a known weight or volume limit. Unmeasured items never manufacture an
 *  overload. */
export const addsLocationOverload = (
  before: LocationCapacity,
  after: LocationCapacity,
): boolean =>
  (after.weightG.overloaded && after.weightG.used > before.weightG.used) ||
  (after.volumeCm3.overloaded && after.volumeCm3.used > before.volumeCm3.used);

/** One destination bin or ancestor whose known capacity limit a return exceeded.
 *  @unread-fields external-output: serialized by wireStockAllocationTransition. */
export type ReturnLocationOverload = {
  readonly capacity: LocationCapacity;
  readonly locationId: number;
  readonly locationPath: string;
};

/** Compare live post-return capacities against pre-return state across every
 *  destination bin and its ancestors using one batched capacity snapshot. */
export const findReturnLocationOverloads = (input: {
  readonly checkedOutAfter: ReadonlyMap<number, number>;
  readonly itemsAfter: readonly StockPhysicalItem[];
  readonly links: readonly StockKitLink[];
  readonly locations: readonly (StockCapacityLocation & {
    readonly path: string;
  })[];
  readonly returnedByItem: ReadonlyMap<number, number>;
  readonly returnedUnitIds: ReadonlySet<number>;
}): readonly ReturnLocationOverload[] => {
  const locationsById = byId(input.locations);
  const itemsById = byId(input.itemsAfter);
  const orderedIds = distinctBy(
    [...input.returnedByItem.keys()].flatMap((itemId) => {
      const item = itemsById.get(itemId);
      return item === undefined
        ? []
        : parentChain(item.locationId, (id) => locationsById.get(id)?.parentId);
    }),
    (id) => id,
  );
  if (orderedIds.length === 0) return [];
  const targetIds = new Set(orderedIds);
  const afterCaps = locationCapacities(
    input.locations,
    input.itemsAfter,
    input.links,
    input.checkedOutAfter,
    targetIds,
  );
  const beforeItems = input.itemsAfter.map((item) =>
    input.returnedUnitIds.has(item.id)
      ? { ...item, status: "checked_out" as const }
      : item,
  );
  const beforeCheckedOut = new Map(
    [
      ...new Set([
        ...input.checkedOutAfter.keys(),
        ...input.returnedByItem.keys(),
      ]),
    ].map((itemId) => {
      const afterQty = input.checkedOutAfter.get(itemId) ?? 0;
      const added = input.returnedUnitIds.has(itemId)
        ? 0
        : (input.returnedByItem.get(itemId) ?? 0);
      return [itemId, afterQty + added] as const;
    }),
  );
  const beforeCaps = locationCapacities(
    input.locations,
    beforeItems,
    input.links,
    beforeCheckedOut,
    targetIds,
  );
  return mapNotNullish((locationId: number): ReturnLocationOverload | null => {
    const before = requiredMapValue(beforeCaps, locationId);
    const after = requiredMapValue(afterCaps, locationId);
    if (!addsLocationOverload(before, after)) return null;
    const location = requiredMapValue(locationsById, locationId);
    return { capacity: after, locationId, locationPath: location.path };
  })(orderedIds);
};

const overloadDetailsOf = (overload: ReturnLocationOverload): string => {
  const { volumeCm3, weightG } = overload.capacity;
  return compact([
    weightG.overloaded && weightG.max !== null
      ? t("stock.scanner.weight_over", {
          max: formatWeightG(weightG.max),
          projected: formatWeightG(weightG.used),
        })
      : null,
    volumeCm3.overloaded && volumeCm3.max !== null
      ? t("stock.scanner.volume_over", {
          max: formatVolumeCm3(volumeCm3.max),
          projected: formatVolumeCm3(volumeCm3.used),
        })
      : null,
  ]).join(", ");
};

const unmeasuredCountOf = ({ capacity }: ReturnLocationOverload): number =>
  Math.max(
    capacity.weightG.overloaded ? capacity.weightG.unmeasuredItems : 0,
    capacity.volumeCm3.overloaded ? capacity.volumeCm3.unmeasuredItems : 0,
  );

/** Format a human-readable notice listing every bin a return pushed over limit. */
export const formatReturnLocationOverloads = (
  overloads: readonly ReturnLocationOverload[],
): string =>
  overloads
    .map((overload) => {
      const details = overloadDetailsOf(overload);
      const unmeasured = unmeasuredCountOf(overload);
      return unmeasured > 0
        ? t("stock.allocation.warning.return_overload_unmeasured", {
            details,
            path: overload.locationPath,
            unmeasured,
          })
        : t("stock.allocation.warning.return_overload", {
            details,
            path: overload.locationPath,
          });
    })
    .join(" ");
