// effects: pure
/** Pure graph and tree checks for warehouse schema anomaly scans. */

import {
  byId,
  mapNotNullish,
  range,
  requiredMapValue,
  sortedNumbers,
} from "#fp";
import { strongComponents } from "#shared/graph.ts";
import type {
  SchemaAnomalyKey,
  SchemaScanReport,
} from "#shared/schema-atlas/types.ts";
import type { KitEdge } from "#shared/stock/accessories.ts";
import {
  bookingWindowOf,
  peakOverlappingQuantity,
  type StockBookingDates,
} from "#shared/stock/allocations.ts";
import { parentPathOf, type TreeLocation } from "#shared/stock/hierarchy.ts";
import type { StockAllocationStatus } from "#shared/stock/machines.ts";
import {
  STOCK_LOCATION_RANK,
  UNIT_QUANTITY,
} from "#shared/stock/primitives.ts";

type Endpoint<Row> = (row: Row) => number | null;
type EdgeEnds<Row> = readonly [from: Endpoint<Row>, to: Endpoint<Row>];

const adjacency =
  <Row>(rows: readonly Row[]) =>
  ([from, to]: EdgeEnds<Row>): ((id: number) => readonly number[]) => {
    const byStart = Map.groupBy(rows, (row) => from(row));
    return (id) => mapNotNullish(to)(byStart.get(id) ?? []);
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
  const byLocationId = byId(locations);
  const components = componentsOf(byLocationId.keys(), locations, [
    (loc) => loc.id,
    (loc) => loc.parentId,
  ]);
  return locations
    .filter((loc) => {
      if (loc.parentId === null) return parentPathOf(loc.path) !== "";
      const parent = byLocationId.get(loc.parentId);
      if (parent === undefined) return true;
      if (STOCK_LOCATION_RANK[parent.kind] >= STOCK_LOCATION_RANK[loc.kind]) {
        return true;
      }
      if (parentPathOf(loc.path) !== parent.path) return true;
      return inSameComponent(components, loc.id, parent.id);
    })
    .map((loc) => loc.id);
};

/** Pure rule metadata for a bounded graph anomaly check. */
export type BoundedGraphRule<Row> = {
  readonly check: SchemaScanReport["incomplete"][number];
  readonly findAnomalies: (
    rows: readonly Row[],
  ) => readonly (number | string)[];
  readonly key: SchemaAnomalyKey;
  readonly prefix: string;
};

/** Turn a bounded graph query result into a scan report, marking `rule.check`
 *  incomplete whenever the query overflowed `budget`. */
export const boundedGraphReport = <Row>(
  rows: readonly Row[],
  limit: number,
  budget: number,
  rule: BoundedGraphRule<Row>,
): SchemaScanReport =>
  rows.length > budget
    ? { anomalies: [], incomplete: [rule.check] }
    : {
        anomalies: rule
          .findAnomalies(rows)
          .slice(0, limit)
          .map((id) => ({
            key: rule.key,
            recordId: `${rule.prefix}:${id}`,
          })),
        incomplete: [],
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

export const LOCATION_PARENT_RULE: BoundedGraphRule<LocationTreeCheckRow> = {
  check: "locations",
  findAnomalies: invalidStockLocationParentIds,
  key: "stock_location_invalid_parent",
  prefix: "stock_location",
};

export const ACCESSORY_CYCLE_RULE: BoundedGraphRule<KitEdge> = {
  check: "kits",
  findAnomalies: stockAccessoryCycleRecords,
  key: "stock_accessory_cycle",
  prefix: "stock_accessory",
};

export type ActiveUnitAllocationRow = StockBookingDates & {
  readonly quantity: number;
  readonly status: StockAllocationStatus;
  readonly stockItemId: number;
};

/** Unit item ids whose active allocations overlap or exceed quantity 1. */
export const unitAllocationOverlapRule = (
  timezone: string,
): BoundedGraphRule<ActiveUnitAllocationRow> => ({
  check: "allocations",
  findAnomalies: (rows) => {
    const byItem = Map.groupBy(rows, (row) => row.stockItemId);
    return sortedNumbers(
      [...byItem.entries()].flatMap(([itemId, itemRows]) => {
        const intervals = itemRows.map((row) => ({
          quantity: row.quantity,
          status: row.status,
          window: bookingWindowOf(row, timezone),
        }));
        return peakOverlappingQuantity(intervals, null).peak > UNIT_QUANTITY
          ? [itemId]
          : [];
      }),
    );
  },
  key: "stock_allocation_overlap",
  prefix: "stock_item",
});

/** Interleave sorted buckets round-robin up to `limit` so one large bucket
 *  cannot hide records from the other buckets. */
export const interleaveCapped = <T>(
  buckets: readonly (readonly T[])[],
  limit: number,
): T[] => {
  const maxLen = Math.max(0, ...buckets.map((bucket) => bucket.length));
  return range(0, maxLen)
    .flatMap((index) =>
      buckets.flatMap((bucket) => {
        const entry = bucket[index];
        return entry === undefined ? [] : [entry];
      }),
    )
    .slice(0, limit);
};
