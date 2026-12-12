/** Bounded live-database scans for impossible warehouse states on `/admin/schema`. */

import { queryAllPrimary } from "#db/client.ts";
import {
  among,
  type Condition,
  type Expr,
  equal,
  greaterThan,
  not,
  or,
  wholeCondition,
} from "#db/select/expression.ts";
import { from } from "#db/select/query.ts";
import type { Node } from "#db/select/shape.ts";
import {
  type TableHandle,
  type TableName,
  type TableWithId,
  tables,
} from "#db/select/tables.ts";
import { type RowsStatement, sql } from "#db/sql.ts";
import type {
  SchemaAnomaly,
  SchemaAnomalyKey,
  SchemaScanReport,
} from "#shared/schema-atlas/types.ts";
import type { KitEdge } from "#shared/stock/accessories.ts";
import {
  ACCESSORY_CYCLE_RULE,
  type BoundedGraphRule,
  boundedGraphReport,
  LOCATION_PARENT_RULE,
  type LocationTreeCheckRow,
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

const MISSING_SCAN_TOKEN = wholeCondition(sql`scan_token_index = ''`);

const LOCATION_MISSING_SCAN_TOKEN_SPEC: StockTableSpec<"stock_locations"> = {
  key: "stock_missing_scan_token",
  prefix: "stock_location",
  table: tables.stock_locations,
  where: () => MISSING_SCAN_TOKEN,
};

const ITEM_MISSING_SCAN_TOKEN_SPEC = itemSpec(
  "stock_missing_scan_token",
  () => MISSING_SCAN_TOKEN,
);

const STOCK_SCAN_BUDGET = 10_000;

const graphScan =
  <Row>(rule: BoundedGraphRule<Row>, query: RowsStatement<Row>) =>
  async (limit: number): Promise<SchemaScanReport> =>
    boundedGraphReport(
      await queryAllPrimary<Row>(query),
      limit,
      STOCK_SCAN_BUDGET,
      rule,
    );

const scanLocationParents = graphScan<LocationTreeCheckRow>(
  LOCATION_PARENT_RULE,
  from(tables.stock_locations)
    .sortedBy("id")
    .limit(STOCK_SCAN_BUDGET + 1)
    .pick("id", "kind", "parentId", "path"),
);

const scanAccessoryCycles = graphScan<KitEdge>(
  ACCESSORY_CYCLE_RULE,
  from(tables.stock_item_accessories)
    .sortedBy("parentItemId", "accessoryItemId")
    .limit(STOCK_SCAN_BUDGET + 1)
    .pick("parentItemId", "accessoryItemId"),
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
export const scanStockAnomalies = async (
  limit: number,
): Promise<SchemaScanReport> => {
  const [
    locations,
    kits,
    nonEmpty,
    missing,
    retired,
    quantities,
    dangling,
    missingLocTokens,
    missingItemTokens,
  ] = await Promise.all([
    scanLocationParents(limit),
    scanAccessoryCycles(limit),
    scanTableSpec(limit, LOCATION_NON_EMPTY_SPEC),
    scanTableSpec(limit, ITEM_MISSING_LOCATION_SPEC),
    scanTableSpec(limit, ITEM_RETIRED_LINKS_SPEC),
    scanTableSpec(limit, ITEM_UNIT_QUANTITY_SPEC),
    scanDanglingLinks(limit),
    scanTableSpec(limit, LOCATION_MISSING_SCAN_TOKEN_SPEC),
    scanTableSpec(limit, ITEM_MISSING_SCAN_TOKEN_SPEC),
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
      ...missingLocTokens,
      ...missingItemTokens,
    ],
    incomplete: [...locations.incomplete, ...kits.incomplete],
  };
};
