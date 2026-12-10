// effects: pure
/** Pure graph and tree checks for warehouse schema anomaly scans. */

import { requiredMapValue } from "#fp";
import { strongComponents } from "#shared/graph.ts";
import type { KitEdge } from "#shared/stock/accessories.ts";
import { parentPathOf, type TreeLocation } from "#shared/stock/hierarchy.ts";
import { STOCK_LOCATION_RANK } from "#shared/stock/primitives.ts";

type Endpoint<Row> = (row: Row) => number | null;
type EdgeEnds<Row> = readonly [from: Endpoint<Row>, to: Endpoint<Row>];

const adjacency =
  <Row>(rows: readonly Row[]) =>
  ([from, to]: EdgeEnds<Row>): ((id: number) => readonly number[]) => {
    const byStart = Map.groupBy(rows, (row) => from(row));
    return (id) =>
      (byStart.get(id) ?? []).flatMap((row) => {
        const target = to(row);
        return target === null ? [] : [target];
      });
  };

const componentsOf = <Row>(
  roots: Iterable<number>,
  rows: readonly Row[],
  [from, to]: EdgeEnds<Row>,
): ReadonlyMap<number, number> => {
  const neighbours = adjacency(rows);
  return strongComponents(
    roots,
    neighbours([from, to]),
    neighbours([to, from]),
  );
};

const inSameComponent = (
  components: ReadonlyMap<number, number>,
  left: number,
  right: number,
) => requiredMapValue(components, left) === requiredMapValue(components, right);

/** The stored location fields that tree integrity checks read. */
export type LocationTreeCheckRow = Omit<TreeLocation, "status">;

/** Location ids whose `parent_id` is missing, cycles, breaks rank order, or
 *  disagrees with the stored `path`. */
export const invalidStockLocationParentIds = (
  locations: readonly LocationTreeCheckRow[],
): number[] => {
  const byId = new Map(locations.map((loc) => [loc.id, loc]));
  const components = componentsOf(byId.keys(), locations, [
    (loc) => loc.id,
    (loc) => loc.parentId,
  ]);
  return locations
    .filter((loc) => {
      if (loc.parentId === null) return parentPathOf(loc.path) !== "";
      const parent = byId.get(loc.parentId);
      if (parent === undefined) return true;
      if (STOCK_LOCATION_RANK[parent.kind] >= STOCK_LOCATION_RANK[loc.kind]) {
        return true;
      }
      if (parentPathOf(loc.path) !== parent.path) return true;
      return inSameComponent(components, loc.id, parent.id);
    })
    .map((loc) => loc.id);
};

/** Kit edges `parent->accessory` that lie on a directed cycle. */
export const stockAccessoryCycleRecords = (
  edges: readonly KitEdge[],
): string[] => {
  const components = componentsOf(
    edges.map((edge) => edge.parentItemId),
    edges,
    [(edge) => edge.parentItemId, (edge) => edge.accessoryItemId],
  );
  return edges
    .filter((edge) =>
      inSameComponent(components, edge.accessoryItemId, edge.parentItemId),
    )
    .map((edge) => `${edge.parentItemId}->${edge.accessoryItemId}`);
};
