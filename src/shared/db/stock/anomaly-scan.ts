/** Bounded live-database scans for impossible warehouse states on `/admin/schema`. */

import type { BlindIndex } from "#crypto/sealed.ts";
import { readBatchPrimary } from "#db/read.ts";
import {
  among,
  type Condition,
  type Expr,
  equal,
  greaterThan,
  not,
  notEqual,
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
import { settingsRead } from "#db/settings/read.ts";
import type { RowsStatement } from "#db/sql.ts";
import { invalidAllocations } from "#db/stock/allocation-checks.ts";
import type {
  SchemaAnomaly,
  SchemaAnomalyKey,
  SchemaScanReport,
} from "#shared/schema-atlas/types.ts";
import {
  ACCESSORY_CYCLE_RULE,
  boundedGraphReport,
  LOCATION_PARENT_RULE,
} from "#shared/stock/anomalies.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_EMPTY_STATUSES,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";
import { todayDateInTz } from "#shared/timezone.ts";

type IdStatusRow = { readonly id: number; readonly status: string };
type EdgeIdsRow = { readonly left: number; readonly right: number };

const BLANK_SCAN_TOKEN_INDEX = "" as BlindIndex;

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
  id: Expr<number | null>,
  alias?: string,
): Expr<boolean> => hasRow(table, (row) => equal(column(row), id), alias);

const missingIn = (
  table: TableHandle<TableWithId>,
  id: Expr<number | null>,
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

const tableSpecQuery = <Name extends "stock_items" | "stock_locations">(
  limit: number,
  spec: StockTableSpec<Name>,
): RowsStatement<IdStatusRow> => {
  const rowOf = (row: Node<Name>) =>
    row as Node<"stock_items"> | Node<"stock_locations">;
  return from(spec.table)
    .where(spec.where)
    .orderBy((row) => [rowOf(row).id])
    .limit(limit)
    .select((row) => ({ id: rowOf(row).id, status: rowOf(row).status }));
};

const tableSpecAnomalies = <Name extends "stock_items" | "stock_locations">(
  spec: StockTableSpec<Name>,
  rows: readonly IdStatusRow[],
): SchemaAnomaly[] =>
  rows.map((row) => ({
    key: spec.key,
    recordId: `${spec.prefix}:${row.id}`,
    ...(spec.withStatus ? { state: row.status } : {}),
  }));

const itemSpec = (
  key: SchemaAnomalyKey,
  where: (item: Node<"stock_items">) => Condition | readonly Condition[],
  withStatus?: boolean,
): StockTableSpec<"stock_items"> => ({
  key,
  prefix: "stock_item",
  table: tables.stock_items,
  where,
  ...(withStatus === undefined ? {} : { withStatus }),
});

const LOCATION_NON_EMPTY_SPEC: StockTableSpec<"stock_locations"> = {
  key: "stock_location_retired_non_empty",
  prefix: "stock_location",
  table: tables.stock_locations,
  where: (loc) => [
    among(loc.status, STOCK_LOCATION_EMPTY_STATUSES),
    or(
      hasRef(tables.stock_locations, (child) => child.parentId, loc.id, "c"),
      hasRef(tables.stock_items, (item) => item.locationId, loc.id),
    ),
  ],
  withStatus: true,
};

const ITEM_MISSING_LOCATION_SPEC = itemSpec(
  "stock_item_missing_location",
  (item) => missingIn(tables.stock_locations, item.locationId),
);

const ITEM_MISSING_POOL_SPEC = itemSpec("stock_item_missing_pool", (item) => [
  notEqual(item.poolId, null),
  missingIn(tables.stock_pools, item.poolId),
]);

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

const LOCATION_MISSING_SCAN_TOKEN_SPEC: StockTableSpec<"stock_locations"> = {
  key: "stock_missing_scan_token",
  prefix: "stock_location",
  table: tables.stock_locations,
  where: (loc) => equal(loc.scanTokenIndex, BLANK_SCAN_TOKEN_INDEX),
};

const ITEM_MISSING_SCAN_TOKEN_SPEC = itemSpec(
  "stock_missing_scan_token",
  (item) => equal(item.scanTokenIndex, BLANK_SCAN_TOKEN_INDEX),
);

const STOCK_SCAN_BUDGET = 10_000;

const danglingEdgeQuery = <Name extends TableName>(
  limit: number,
  spec: {
    readonly left: (row: Node<Name>) => Expr<number>;
    readonly leftTable: TableHandle<TableWithId>;
    readonly right: (row: Node<Name>) => Expr<number>;
    readonly rightTable: TableHandle<TableWithId>;
    readonly table: TableHandle<Name>;
  },
): RowsStatement<EdgeIdsRow> =>
  from(spec.table)
    .where((row) =>
      or(
        missingIn(spec.leftTable, spec.left(row)),
        missingIn(spec.rightTable, spec.right(row)),
      ),
    )
    .orderBy((row) => [spec.left(row), spec.right(row)])
    .limit(limit)
    .select((row) => ({ left: spec.left(row), right: spec.right(row) }));

const danglingListing = <
  Name extends "stock_item_listings" | "stock_pool_listings",
>(
  limit: number,
  table: TableHandle<Name>,
  leftTable: TableHandle<TableWithId>,
  left: (row: Node<Name>) => Expr<number>,
  right: (row: Node<Name>) => Expr<number>,
) =>
  danglingEdgeQuery(limit, {
    left,
    leftTable,
    right,
    rightTable: tables.listings,
    table,
  });

const formatEdges = (
  prefix: "stock_accessory" | "stock_listing" | "stock_pool_listing",
  rows: readonly EdgeIdsRow[],
): string[] => rows.map(({ left, right }) => `${prefix}:${left}->${right}`);

/** Check a bounded consistent primary snapshot for each warehouse rule. */
export const scanStockAnomalies = async (
  limit: number,
): Promise<SchemaScanReport> => {
  const listingId = (link: { listingId: Expr<number> }) => link.listingId;
  const [
    locationRows,
    kitRows,
    nonEmptyRows,
    missingLocRows,
    missingPoolRows,
    retiredLinkRows,
    unitQtyRows,
    danglingAccRows,
    danglingListRows,
    danglingPoolListRows,
    missingLocTokenRows,
    missingItemTokenRows,
    invalidReservations,
  ] = await readBatchPrimary([
    from(tables.stock_locations)
      .sortedBy("id")
      .limit(STOCK_SCAN_BUDGET + 1)
      .pick("id", "kind", "parentId", "path"),
    from(tables.stock_item_accessories)
      .sortedBy("parentItemId", "accessoryItemId")
      .limit(STOCK_SCAN_BUDGET + 1)
      .pick("parentItemId", "accessoryItemId"),
    tableSpecQuery(limit, LOCATION_NON_EMPTY_SPEC),
    tableSpecQuery(limit, ITEM_MISSING_LOCATION_SPEC),
    tableSpecQuery(limit, ITEM_MISSING_POOL_SPEC),
    tableSpecQuery(limit, ITEM_RETIRED_LINKS_SPEC),
    tableSpecQuery(limit, ITEM_UNIT_QUANTITY_SPEC),
    danglingEdgeQuery(limit, {
      left: (acc) => acc.parentItemId,
      leftTable: tables.stock_items,
      right: (acc) => acc.accessoryItemId,
      rightTable: tables.stock_items,
      table: tables.stock_item_accessories,
    }),
    danglingListing(
      limit,
      tables.stock_item_listings,
      tables.stock_items,
      (link) => link.stockItemId,
      listingId,
    ),
    danglingListing(
      limit,
      tables.stock_pool_listings,
      tables.stock_pools,
      (link) => link.poolId,
      listingId,
    ),
    tableSpecQuery(limit, LOCATION_MISSING_SCAN_TOKEN_SPEC),
    tableSpecQuery(limit, ITEM_MISSING_SCAN_TOKEN_SPEC),
    invalidAllocations(limit, todayDateInTz(settingsRead.timezone)),
  ]);

  const locations = boundedGraphReport(
    locationRows,
    limit,
    STOCK_SCAN_BUDGET,
    LOCATION_PARENT_RULE,
  );
  const kits = boundedGraphReport(
    kitRows,
    limit,
    STOCK_SCAN_BUDGET,
    ACCESSORY_CYCLE_RULE,
  );
  const dangling: SchemaAnomaly[] = [
    ...formatEdges("stock_accessory", danglingAccRows),
    ...formatEdges("stock_listing", danglingListRows),
    ...formatEdges("stock_pool_listing", danglingPoolListRows),
  ]
    .toSorted()
    .slice(0, limit)
    .map((recordId) => ({ key: "stock_dangling_link", recordId }));

  return {
    anomalies: [
      ...locations.anomalies,
      ...tableSpecAnomalies(LOCATION_NON_EMPTY_SPEC, nonEmptyRows),
      ...tableSpecAnomalies(ITEM_MISSING_LOCATION_SPEC, missingLocRows),
      ...tableSpecAnomalies(ITEM_MISSING_POOL_SPEC, missingPoolRows),
      ...tableSpecAnomalies(ITEM_RETIRED_LINKS_SPEC, retiredLinkRows),
      ...kits.anomalies,
      ...tableSpecAnomalies(ITEM_UNIT_QUANTITY_SPEC, unitQtyRows),
      ...dangling,
      ...tableSpecAnomalies(
        LOCATION_MISSING_SCAN_TOKEN_SPEC,
        missingLocTokenRows,
      ),
      ...tableSpecAnomalies(ITEM_MISSING_SCAN_TOKEN_SPEC, missingItemTokenRows),
      ...invalidReservations.map(
        ({ id }): SchemaAnomaly => ({
          key: "stock_allocation_invalid",
          recordId: `stock_allocation:${id}`,
        }),
      ),
    ],
    incomplete: [...locations.incomplete, ...kits.incomplete],
  };
};
