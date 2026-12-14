/** Bounded live-database scans for impossible warehouse states on `/admin/schema`. */

import type { BlindIndex } from "#crypto/sealed.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { readBatchPrimary } from "#db/read.ts";
import {
  among,
  and,
  type Condition,
  type Expr,
  equal,
  greaterThan,
  not,
  notEqual,
  or,
  orZero,
  sum,
  valued,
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
import { type RowsStatement, sql } from "#db/sql.ts";
import { allocationWindowColumns } from "#db/stock/allocation-guards.ts";
import {
  hasRef,
  hasRow,
  type IdStatusRow,
  itemSpec,
  locationSpec,
  missingIn,
  STOCK_SCAN_BUDGET,
  tableSpecAnomalies,
  tableSpecQuery,
} from "#db/stock/anomaly-helpers.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  SchemaAnomaly,
  SchemaScanReport,
} from "#shared/schema-atlas/types.ts";
import {
  ACCESSORY_CYCLE_RULE,
  type ActiveUnitAllocationRow,
  boundedGraphReport,
  interleaveCapped,
  LOCATION_PARENT_RULE,
  unitAllocationOverlapRule,
} from "#shared/stock/anomalies.ts";
import {
  ACTIVE_ALLOCATION_STATUSES,
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_EMPTY_STATUSES,
} from "#shared/stock/machines.ts";
import { UNIT_QUANTITY, UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";

type EdgeIdsRow = { readonly left: number; readonly right: number };

const BLANK_SCAN_TOKEN_INDEX = "" as BlindIndex;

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

const locationHasChildrenOrItems = (locationId: Expr<number>): Expr<boolean> =>
  or(
    hasRef(tables.stock_locations, (child) => child.parentId, locationId, "c"),
    hasRef(tables.stock_items, (item) => item.locationId, locationId),
  );

const LOCATION_NON_EMPTY_SPEC = locationSpec(
  "stock_location_retired_non_empty",
  (loc) => [
    among(loc.status, STOCK_LOCATION_EMPTY_STATUSES),
    locationHasChildrenOrItems(loc.id),
  ],
  true,
);

const ITEM_MISSING_LOCATION_SPEC = itemSpec(
  "stock_item_missing_location",
  (item) => missingIn(tables.stock_locations, item.locationId),
);

const ITEM_MISSING_POOL_SPEC = itemSpec("stock_item_missing_pool", (item) => [
  valued<boolean>(sql`${item.poolId} IS NOT NULL`),
  not(
    hasRow(tables.stock_pools, (pool) =>
      valued<boolean>(sql`${pool.id} = ${item.poolId}`),
    ),
  ),
]);

const itemAllocationsWhere =
  (
    item: Node<"stock_items">,
    statusCheck: (alloc: Node<"stock_allocations">) => Condition,
  ) =>
  (alloc: Node<"stock_allocations">): Condition[] => [
    equal(alloc.stockItemId, item.id),
    statusCheck(alloc),
  ];

const itemCheckedOutAllocations = (item: Node<"stock_items">) =>
  itemAllocationsWhere(item, (alloc) => equal(alloc.status, "checked_out"));

const ITEM_OVER_CHECKED_OUT_SPEC = itemSpec(
  "stock_allocation_over_checked_out",
  (item) =>
    greaterThan(
      orZero(
        from(tables.stock_allocations)
          .where(itemCheckedOutAllocations(item))
          .scalar((alloc) => sum(alloc.quantity)),
      ),
      item.quantity,
    ),
  true,
);

const ITEM_ALLOCATION_STATUS_MISMATCH_SPEC = itemSpec(
  "stock_allocation_status_mismatch",
  (item) =>
    or(
      and(
        among(item.status, STOCK_ITEM_MACHINE.deletableStatuses),
        hasRow(
          tables.stock_allocations,
          itemAllocationsWhere(item, (alloc) =>
            among(alloc.status, ACTIVE_ALLOCATION_STATUSES),
          ),
        ),
      ),
      and(
        hasRow(tables.stock_allocations, itemCheckedOutAllocations(item)),
        or(
          and(
            equal(item.trackingMode, UNIT_TRACKING_MODE),
            notEqual(item.status, "checked_out"),
          ),
          and(
            notEqual(item.trackingMode, UNIT_TRACKING_MODE),
            notEqual(item.status, "available"),
          ),
        ),
      ),
      and(
        hasRow(
          tables.stock_allocations,
          itemAllocationsWhere(item, (alloc) =>
            equal(alloc.status, "reserved"),
          ),
        ),
        or(
          and(
            equal(item.trackingMode, UNIT_TRACKING_MODE),
            among(item.status, ["available", "in_transit"]),
          ),
          and(
            notEqual(item.trackingMode, UNIT_TRACKING_MODE),
            among(item.status, ["checked_out", "in_transit", "reserved"]),
          ),
        ),
      ),
    ),
  true,
);

const allocationDanglingQuery = (limit: number): RowsStatement<IdStatusRow> =>
  from(tables.stock_allocations)
    .where((alloc) =>
      or(
        missingIn(tables.stock_items, alloc.stockItemId),
        missingIn(tables.listing_attendees, alloc.listingAttendeeId),
        hasRow(tables.listing_attendees, (line) => [
          equal(line.id, alloc.listingAttendeeId),
          or(
            missingIn(tables.attendees, line.attendeeId),
            missingIn(tables.listings, line.listingId),
            hasRow(tables.attendees, (attendee) => [
              equal(attendee.id, line.attendeeId),
              notEqual(attendee.kind, ATTENDEE_KIND),
            ]),
            and(
              among(alloc.status, ACTIVE_ALLOCATION_STATUSES),
              equal(line.quantity, 0),
            ),
          ),
        ]),
      ),
    )
    .orderBy((alloc) => [alloc.id])
    .limit(limit)
    .select((alloc) => ({ id: alloc.id, status: alloc.status }));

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

const unitHasOverQuantityLink = (itemId: Expr<number>): Expr<boolean> =>
  or(
    hasOverUnitQuantity(
      tables.stock_item_accessories,
      (acc) => acc.accessoryItemId,
      itemId,
    ),
    hasOverUnitQuantity(
      tables.stock_item_listings,
      (link) => link.stockItemId,
      itemId,
    ),
  );

const ITEM_UNIT_QUANTITY_SPEC = itemSpec("stock_unit_link_quantity", (item) => [
  equal(item.trackingMode, UNIT_TRACKING_MODE),
  unitHasOverQuantityLink(item.id),
]);

const LOCATION_MISSING_SCAN_TOKEN_SPEC = locationSpec(
  "stock_missing_scan_token",
  (loc) => equal(loc.scanTokenIndex, BLANK_SCAN_TOKEN_INDEX),
);

const ITEM_MISSING_SCAN_TOKEN_SPEC = itemSpec(
  "stock_missing_scan_token",
  (item) => equal(item.scanTokenIndex, BLANK_SCAN_TOKEN_INDEX),
);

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
    .select((row) => ({
      left: spec.left(row),
      right: spec.right(row),
    }));

const danglingListingEdgeQuery = <
  Name extends "stock_item_listings" | "stock_pool_listings",
>(
  limit: number,
  table: TableHandle<Name>,
  leftTable: TableHandle<TableWithId>,
  cols: (row: Node<Name>) => readonly [Expr<number>, Expr<number>],
): RowsStatement<EdgeIdsRow> =>
  danglingEdgeQuery(limit, {
    left: (row) => cols(row)[0],
    leftTable,
    right: (row) => cols(row)[1],
    rightTable: tables.listings,
    table,
  });

const formatEdges = (
  prefix: "stock_accessory" | "stock_listing" | "stock_pool_listing",
  rows: readonly EdgeIdsRow[],
): string[] =>
  rows.map(({ left, right }) => `${prefix}:${left}->${right}`).toSorted();

const activeUnitAllocationsQuery = (): RowsStatement<ActiveUnitAllocationRow> =>
  from(tables.stock_allocations, {
    listingAttendee: { listing: {} },
    stockItem: {},
  })
    .where((alloc) => [
      among(alloc.status, ACTIVE_ALLOCATION_STATUSES),
      equal(alloc.stockItem.trackingMode, UNIT_TRACKING_MODE),
    ])
    .orderBy((alloc) => [alloc.id])
    .limit(STOCK_SCAN_BUDGET + 1)
    .select((alloc) => ({
      ...allocationWindowColumns(alloc),
      stockItemId: alloc.stockItemId,
    }));

const TABLE_SPECS = [
  LOCATION_NON_EMPTY_SPEC,
  ITEM_MISSING_LOCATION_SPEC,
  ITEM_MISSING_POOL_SPEC,
  ITEM_RETIRED_LINKS_SPEC,
  ITEM_UNIT_QUANTITY_SPEC,
  LOCATION_MISSING_SCAN_TOKEN_SPEC,
  ITEM_MISSING_SCAN_TOKEN_SPEC,
  ITEM_OVER_CHECKED_OUT_SPEC,
  ITEM_ALLOCATION_STATUS_MISMATCH_SPEC,
] as const;

/** Check a bounded consistent primary snapshot for each warehouse rule. */
export const scanStockAnomalies = async (
  limit: number,
): Promise<SchemaScanReport> => {
  const [
    locationRows,
    kitRows,
    danglingAccRows,
    danglingListRows,
    danglingPoolListRows,
    danglingAllocRows,
    activeUnitAllocRows,
    ...tableSpecRowSets
  ] = await readBatchPrimary([
    from(tables.stock_locations)
      .sortedBy("id")
      .limit(STOCK_SCAN_BUDGET + 1)
      .pick("id", "kind", "parentId", "path"),
    from(tables.stock_item_accessories)
      .sortedBy("parentItemId", "accessoryItemId")
      .limit(STOCK_SCAN_BUDGET + 1)
      .pick("parentItemId", "accessoryItemId"),
    danglingEdgeQuery(limit, {
      left: (row) => row.parentItemId,
      leftTable: tables.stock_items,
      right: (row) => row.accessoryItemId,
      rightTable: tables.stock_items,
      table: tables.stock_item_accessories,
    }),
    danglingListingEdgeQuery(
      limit,
      tables.stock_item_listings,
      tables.stock_items,
      (row) => [row.stockItemId, row.listingId],
    ),
    danglingListingEdgeQuery(
      limit,
      tables.stock_pool_listings,
      tables.stock_pools,
      (row) => [row.poolId, row.listingId],
    ),
    allocationDanglingQuery(limit),
    activeUnitAllocationsQuery(),
    ...TABLE_SPECS.map((spec) => tableSpecQuery(limit, spec)),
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
  const overlaps = boundedGraphReport(
    activeUnitAllocRows,
    limit,
    STOCK_SCAN_BUDGET,
    unitAllocationOverlapRule(settingsRead.timezone),
  );
  const dangling: SchemaAnomaly[] = interleaveCapped(
    [
      formatEdges("stock_accessory", danglingAccRows),
      formatEdges("stock_listing", danglingListRows),
      formatEdges("stock_pool_listing", danglingPoolListRows),
    ],
    limit,
  ).map((recordId) => ({ key: "stock_dangling_link", recordId }));
  const danglingAllocs: SchemaAnomaly[] = danglingAllocRows.map((row) => ({
    key: "stock_allocation_dangling_ref",
    recordId: `stock_allocation:${row.id}`,
    state: row.status,
  }));
  const tableAnomalies = TABLE_SPECS.flatMap((spec, index) =>
    tableSpecAnomalies(
      spec,
      requireValue(
        tableSpecRowSets[index],
        `Missing anomaly batch result for ${spec.key}`,
      ),
    ),
  );

  return {
    anomalies: [
      ...locations.anomalies,
      ...kits.anomalies,
      ...dangling,
      ...danglingAllocs,
      ...tableAnomalies,
      ...overlaps.anomalies,
    ],
    incomplete: [
      ...locations.incomplete,
      ...kits.incomplete,
      ...overlaps.incomplete,
    ],
  };
};
