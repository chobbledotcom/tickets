// effects: pure
/** Pure graph and tree checks for warehouse schema anomaly scans. */

import { reachableFrom } from "#shared/graph.ts";
import { parentPathOf, type TreeLocation } from "#shared/stock/hierarchy.ts";
import { STOCK_LOCATION_RANK } from "#shared/stock/primitives.ts";

/** The stored location fields that tree integrity checks read. */
export type LocationTreeCheckRow = Omit<TreeLocation, "status">;

/** One directed kit edge from `stock_item_accessories`. */
export type AccessoryGraphEdge = {
  readonly accessoryItemId: number;
  readonly parentItemId: number;
};

/** Location ids whose `parent_id` is missing, cycles, breaks rank order, or
 *  disagrees with the stored `path`. */
export const invalidStockLocationParentIds = (
  locations: readonly LocationTreeCheckRow[],
): number[] => {
  const byId = new Map(locations.map((loc) => [loc.id, loc]));
  const parentOf = (id: number): readonly number[] => {
    const loc = byId.get(id);
    return loc === undefined || loc.parentId === null ? [] : [loc.parentId];
  };
  return locations
    .filter((loc) => {
      if (loc.parentId === null) return parentPathOf(loc.path) !== "";
      const parent = byId.get(loc.parentId);
      if (parent === undefined) return true;
      if (STOCK_LOCATION_RANK[parent.kind] >= STOCK_LOCATION_RANK[loc.kind]) {
        return true;
      }
      if (parentPathOf(loc.path) !== parent.path) return true;
      return reachableFrom(loc.parentId, parentOf).has(loc.id);
    })
    .map((loc) => loc.id);
};

/** Kit edges `parent->accessory` that lie on a directed cycle. */
export const stockAccessoryCycleRecords = (
  edges: readonly AccessoryGraphEdge[],
): string[] => {
  const childrenByParent = Map.groupBy(edges, (edge) => edge.parentItemId);
  const childrenOf = (id: number): readonly number[] =>
    (childrenByParent.get(id) ?? []).map((edge) => edge.accessoryItemId);
  return edges
    .filter((edge) =>
      reachableFrom(edge.accessoryItemId, childrenOf).has(edge.parentItemId),
    )
    .map((edge) => `${edge.parentItemId}->${edge.accessoryItemId}`);
};
