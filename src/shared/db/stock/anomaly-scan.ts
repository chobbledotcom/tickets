/** Bounded live-database scans for impossible warehouse states on `/admin/schema`. */

import { queryAllPrimary, resultRows, withReadSnapshot } from "#db/client.ts";
import {
  among,
  type Condition,
  type Expr,
  equal,
  greaterThan,
  not,
  or,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import {
  type TableHandle,
  type TableName,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import { collectPages } from "#fp";
import type {
  SchemaAnomaly,
  SchemaAnomalyKey,
  SchemaScanReport,
} from "#shared/schema-atlas/types.ts";
import type { KitEdge } from "#shared/stock/accessories.ts";
import {
  invalidStockLocationParentIds,
  type LocationTreeCheckRow,
  stockAccessoryCycleRecords,
} from "#shared/stock/anomalies.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_EMPTY_STATUSES,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";

type IdStatusRow = { readonly id: number; readonly status: string };
type EdgeIdsRow = { readonly left: number; readonly right: number };

const hasRow = <Name extends TableName>(
  table: TableHandle<Name>,
  test: (row: Node<Name>) => Condition | readonly Condition[],
  alias?: string,
): Expr<boolean> => {
  const base = from(table);
  return (alias === undefined ? base : base.as(alias)).where(test).exists();
};

const hasRef = <Name extends TableName>(
  table: TableHandle<Name>,
  column: (row: Node<Name>) => Expr<string | number | null>,
  id: Expr<number>,
  alias?: string,
): Expr<boolean> => hasRow(table, (row) => equal(column(row), id), alias);

const missingIn = (
  table: TableHandle<TableWithId>,
  id: Expr<number>,
): Expr<boolean> => not(hasRef(table, (row) => row.id, id));

const hasOverUnitQuantity = <
  Name extends "stock_item_accessories" | "stock_item_listings",
>(
  table: TableHandle<Name>,
  itemIdOf: (row: Node<Name>) => Expr<number>,
  itemId: Expr<number>,
): Expr<boolean> =>
  hasRow(table, (row) => [
    equal(itemIdOf(row), itemId),
    greaterThan(
      (row as Node<"stock_item_accessories"> | Node<"stock_item_listings">)
        .quantityRequired,
      UNIT_QUANTITY,
    ),
  ]);

type StockTableSpec<Name extends "stock_items" | "stock_locations"> = {
  readonly key: SchemaAnomalyKey;
  readonly prefix: "stock_item" | "stock_location";
  readonly table: TableHandle<Name>;
  readonly where: (row: Node<Name>) => Condition | readonly Condition[];
  readonly withStatus?: boolean;
};

const scanTableSpec = async <Name extends "stock_items" | "stock_locations">(
  limit: number,
  spec: StockTableSpec<Name>,
): Promise<SchemaAnomaly[]> => {
  const rowOf = (row: Node<Name>) =>
    row as Node<"stock_items"> | Node<"stock_locations">;
  const rows = await queryAllPrimary<IdStatusRow>(
    from(spec.table)
      .where(spec.where)
      .orderBy((row) => [rowOf(row).id])
      .limit(limit)
      .select((row) => ({ id: rowOf(row).id, status: rowOf(row).status })),
  );
  return rows.map((row) => ({
    key: spec.key,
    recordId: `${spec.prefix}:${row.id}`,
    ...(spec.withStatus ? { state: row.status } : {}),
  }));
};

const itemSpec = (
  key: SchemaAnomalyKey,
  where: (item: Node<"stock_items">) => Condition | readonly Condition[],
  withStatus?: boolean,
): StockTableSpec<"stock_items"> => ({
  key,
  prefix: "stock_item",
  table: tables.stock_items,
  where,
  ...(withStatus ? { withStatus } : {}),
});

const LOCATION_NON_EMPTY_SPEC: StockTableSpec<"stock_locations"> = {
  key: "stock_location_retired_non_empty",
  prefix: "stock_location",
  table: tables.stock_locations,
  where: (loc) => [
    among(loc.status, STOCK_LOCATION_EMPTY_STATUSES),
    or(
      hasRef(
        tables.stock_locations,
        (child) => child.parentId,
        loc.id,
        "child",
      ),
      hasRef(tables.stock_items, (item) => item.locationId, loc.id),
    ),
  ],
  withStatus: true,
};

const ITEM_MISSING_LOCATION_SPEC = itemSpec(
  "stock_item_missing_location",
  (item) => missingIn(tables.stock_locations, item.locationId),
);

const ITEM_RETIRED_LINKS_SPEC = itemSpec(
  "stock_item_retired_with_links",
  (item) => [
    among(item.status, STOCK_ITEM_MACHINE.deletableStatuses),
    or(
      hasRow(tables.stock_item_accessories, (acc) =>
        or(
          equal(acc.parentItemId, item.id),
          equal(acc.accessoryItemId, item.id),
        ),
      ),
      hasRef(tables.stock_item_listings, (link) => link.stockItemId, item.id),
    ),
  ],
  true,
);

const ITEM_UNIT_QUANTITY_SPEC = itemSpec("stock_unit_link_quantity", (item) => [
  equal(item.trackingMode, UNIT_TRACKING_MODE),
  or(
    hasOverUnitQuantity(
      tables.stock_item_accessories,
      (acc) => acc.accessoryItemId,
      item.id,
    ),
    hasOverUnitQuantity(
      tables.stock_item_listings,
      (link) => link.stockItemId,
      item.id,
    ),
  ),
]);

export const STOCK_SCAN_BUDGET = 10_000;

const graphReport = <Row>(
  rows: readonly Row[],
  limit: number,
  budget: number,
  check: SchemaScanReport["incomplete"][number],
  findAnomalies: (rows: readonly Row[]) => readonly (number | string)[],
  key: SchemaAnomalyKey,
  prefix: string,
): SchemaScanReport =>
  rows.length > budget
    ? { anomalies: [], incomplete: [check] }
    : {
        anomalies: findAnomalies(rows)
          .slice(0, limit)
          .map((id) => ({
            key,
            recordId: `${prefix}:${id}`,
          })),
        incomplete: [],
      };

type BudgetedScan = (
  limit: number,
  budget: number,
) => Promise<SchemaScanReport>;

const scanLocationParents: BudgetedScan = async (limit, budget) => {
  const locations = await withReadSnapshot((tx) =>
    collectPages(
      { after: 0, remaining: budget + 1 },
      async ({ after, remaining }) => {
        const count = Math.min(1000, remaining);
        const items = resultRows<LocationTreeCheckRow>(
          await tx.execute(
            from(tables.stock_locations)
              .where((loc) => greaterThan(loc.id, after))
              .orderBy((loc) => [loc.id])
              .limit(count)
              .pick("id", "kind", "parentId", "path"),
          ),
        );
        const last = items.at(-1);
        return {
          items,
          next:
            last === undefined || items.length < count || count === remaining
              ? null
              : { after: last.id, remaining: remaining - items.length },
        };
      },
    ),
  );
  return graphReport(
    locations,
    limit,
    budget,
    "locations",
    invalidStockLocationParentIds,
    "stock_location_invalid_parent",
    "stock_location",
  );
};

const scanAccessoryCycles: BudgetedScan = async (limit, budget) =>
  graphReport(
    await queryAllPrimary<KitEdge>(
      from(tables.stock_item_accessories)
        .sortedBy("parentItemId", "accessoryItemId")
        .limit(budget + 1)
        .pick("parentItemId", "accessoryItemId"),
    ),
    limit,
    budget,
    "kits",
    stockAccessoryCycleRecords,
    "stock_accessory_cycle",
    "stock_accessory",
  );

const scanDanglingEdge = async <Name extends TableName>(
  limit: number,
  spec: {
    readonly left: (row: Node<Name>) => Expr<number>;
    readonly leftTable: TableHandle<TableWithId>;
    readonly prefix: "stock_accessory" | "stock_listing";
    readonly right: (row: Node<Name>) => Expr<number>;
    readonly rightTable: TableHandle<TableWithId>;
    readonly table: TableHandle<Name>;
  },
): Promise<string[]> =>
  (
    await queryAllPrimary<EdgeIdsRow>(
      from(spec.table)
        .where((row) =>
          or(
            missingIn(spec.leftTable, spec.left(row)),
            missingIn(spec.rightTable, spec.right(row)),
          ),
        )
        .orderBy((row) => [spec.left(row), spec.right(row)])
        .limit(limit)
        .select((row) => ({ left: spec.left(row), right: spec.right(row) })),
    )
  ).map(({ left, right }) => `${spec.prefix}:${left}->${right}`);

const scanDanglingLinks = async (limit: number): Promise<SchemaAnomaly[]> => {
  const [accessories, listings] = await Promise.all([
    scanDanglingEdge(limit, {
      left: (acc) => acc.parentItemId,
      leftTable: tables.stock_items,
      prefix: "stock_accessory",
      right: (acc) => acc.accessoryItemId,
      rightTable: tables.stock_items,
      table: tables.stock_item_accessories,
    }),
    scanDanglingEdge(limit, {
      left: (link) => link.stockItemId,
      leftTable: tables.stock_items,
      prefix: "stock_listing",
      right: (link) => link.listingId,
      rightTable: tables.listings,
      table: tables.stock_item_listings,
    }),
  ]);
  return [...accessories, ...listings]
    .toSorted()
    .slice(0, limit)
    .map((recordId) => ({ key: "stock_dangling_link", recordId }));
};

/** Check a bounded snapshot for each warehouse rule. */
export const scanStockAnomalies: BudgetedScan = async (limit, budget) => {
  const [locations, kits, nonEmpty, missing, retired, quantities, dangling] =
    await Promise.all([
      scanLocationParents(limit, budget),
      scanAccessoryCycles(limit, budget),
      scanTableSpec(limit, LOCATION_NON_EMPTY_SPEC),
      scanTableSpec(limit, ITEM_MISSING_LOCATION_SPEC),
      scanTableSpec(limit, ITEM_RETIRED_LINKS_SPEC),
      scanTableSpec(limit, ITEM_UNIT_QUANTITY_SPEC),
      scanDanglingLinks(limit),
    ]);
  return {
    anomalies: [
      ...locations.anomalies,
      ...nonEmpty,
      ...missing,
      ...retired,
      ...kits.anomalies,
      ...quantities,
      ...dangling,
    ],
    incomplete: [...locations.incomplete, ...kits.incomplete],
  };
};
