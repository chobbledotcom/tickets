/** Bounded live-database scans for impossible warehouse states on `/admin/schema`. */

import type { BlindIndex } from "#crypto/sealed.ts";
import { ATTENDEE_KIND } from "#db/attendees/kind.ts";
import { readBatchPrimary } from "#db/read.ts";
import {
  among,
  and,
  atLeast,
  atMost,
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
import {
  directKitLinks,
  multiUnitAccessoryLinkQuery,
} from "#db/stock/accessories.ts";
import {
  allocationWindowColumns,
  withStandardListingDate,
} from "#db/stock/allocations/guards.ts";
import { activeAllocation } from "#db/stock/allocations/on-hand.ts";
import {
  allocationSpec,
  hasRow,
  itemSpec,
  locationSpec,
  missingIn,
  STOCK_SCAN_BUDGET,
  tableSpecAnomalies,
} from "#db/stock/anomaly-helpers.ts";
import {
  itemListingLinksQuery,
  multiUnitListingLinkQuery,
} from "#db/stock/item-listings.ts";
import {
  locationChildrenQuery,
  locationItemsQuery,
} from "#db/stock/locations.ts";
import { requireValue } from "#shared/required-value.ts";
import type {
  SchemaAnomaly,
  SchemaScanReport,
} from "#shared/schema-atlas/types.ts";
import type { AllocationDateRow } from "#shared/stock/allocations/rules.ts";
import {
  ACCESSORY_CYCLE_RULE,
  boundedGraphReport,
  interleaveCapped,
  LOCATION_PARENT_RULE,
  unitAllocationOverlapRule,
} from "#shared/stock/anomalies.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_EMPTY_STATUSES,
} from "#shared/stock/machines.ts";
import { UNIT_TRACKING_MODE } from "#shared/stock/primitives.ts";

type EdgeIdsRow = { readonly left: number; readonly right: number };

const BLANK_SCAN_TOKEN_INDEX = "" as BlindIndex;

const LOCATION_NON_EMPTY_SPEC = locationSpec(
  "stock_location_retired_non_empty",
  (loc) => [
    among(loc.status, STOCK_LOCATION_EMPTY_STATUSES),
    or(
      locationChildrenQuery(loc.id).as("c").exists(),
      locationItemsQuery(loc.id).exists(),
    ),
  ],
  true,
);

const ITEM_MISSING_LOCATION_SPEC = itemSpec(
  "stock_item_missing_location",
  (item) => missingIn(tables.stock_locations, item.locationId),
);

const ITEM_MISSING_POOL_SPEC = itemSpec("stock_item_missing_pool", (item) => [
  notEqual(item.poolId, null),
  missingIn(tables.stock_pools, item.poolId),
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
          itemAllocationsWhere(item, activeAllocation),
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

const manualReserveMovement = (
  item: Node<"stock_items">,
  move: Node<"stock_movements">,
): Condition[] => [
  equal(move.stockItemId, item.id),
  equal(move.kind, "status_change"),
  equal(move.fromStatus, "available"),
  equal(move.toStatus, "reserved"),
];

/** Flag unit items with an active order allocation whose latest `available ->
 *  reserved` movement started with no live allocation and no later transfer. */
const noItemAllocation = (
  item: Node<"stock_items">,
  extra: (alloc: Node<"stock_allocations">) => readonly Condition[],
): Condition =>
  not(
    hasRow(tables.stock_allocations, (alloc) => [
      equal(alloc.stockItemId, item.id),
      ...extra(alloc),
    ]),
  );

const ITEM_MANUAL_HOLD_OVERLAP_SPEC = itemSpec(
  "stock_manual_hold_overlap",
  (item) => [
    equal(item.trackingMode, UNIT_TRACKING_MODE),
    hasRow(
      tables.stock_allocations,
      itemAllocationsWhere(item, activeAllocation),
    ),
    from(tables.stock_movements)
      .as("reserve_move")
      .where((move) => [
        ...manualReserveMovement(item, move),
        not(
          from(tables.stock_movements)
            .as("later_move")
            .where((later) => [
              ...manualReserveMovement(item, later),
              greaterThan(later.id, move.id),
            ])
            .exists(),
        ),
        noItemAllocation(item, (alloc) => [
          atMost(alloc.created, move.created),
          or(activeAllocation(alloc), atLeast(alloc.updatedAt, move.created)),
        ]),
        noItemAllocation(item, (alloc) => [
          atLeast(alloc.created, move.created),
          valued<boolean>(sql`${alloc.idempotencyKey} GLOB 'transfer:*'`),
        ]),
      ])
      .exists(),
  ],
  true,
);

const ALLOCATION_DANGLING_SPEC = allocationSpec(
  "stock_allocation_dangling_ref",
  (alloc) =>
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
          and(activeAllocation(alloc), equal(line.quantity, 0)),
        ),
      ]),
    ),
  true,
);

const ITEM_RETIRED_LINKS_SPEC = itemSpec(
  "stock_item_retired_with_links",
  (item) => [
    among(item.status, STOCK_ITEM_MACHINE.deletableStatuses),
    or(
      directKitLinks(item.id).exists(),
      itemListingLinksQuery(item.id).exists(),
    ),
  ],
  true,
);

const ITEM_UNIT_QUANTITY_SPEC = itemSpec("stock_unit_link_quantity", (item) => [
  equal(item.trackingMode, UNIT_TRACKING_MODE),
  or(
    multiUnitAccessoryLinkQuery(item.id).exists(),
    multiUnitListingLinkQuery(item.id).exists(),
  ),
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

const activeUnitAllocationsQuery = (): RowsStatement<AllocationDateRow> =>
  withStandardListingDate(
    from(tables.stock_allocations, {
      listingAttendee: {},
      stockItem: {},
    }),
  )
    .where((alloc) => [
      activeAllocation(alloc),
      equal(alloc.stockItem.trackingMode, UNIT_TRACKING_MODE),
    ])
    .orderBy((alloc) => [alloc.id])
    .limit(STOCK_SCAN_BUDGET + 1)
    .select((alloc) => allocationWindowColumns(alloc, alloc.listing.date));

const TABLE_SPECS = [
  ALLOCATION_DANGLING_SPEC,
  LOCATION_NON_EMPTY_SPEC,
  ITEM_MISSING_LOCATION_SPEC,
  ITEM_MISSING_POOL_SPEC,
  ITEM_RETIRED_LINKS_SPEC,
  ITEM_UNIT_QUANTITY_SPEC,
  LOCATION_MISSING_SCAN_TOKEN_SPEC,
  ITEM_MISSING_SCAN_TOKEN_SPEC,
  ITEM_OVER_CHECKED_OUT_SPEC,
  ITEM_ALLOCATION_STATUS_MISMATCH_SPEC,
  ITEM_MANUAL_HOLD_OVERLAP_SPEC,
] as const;

/** Check a bounded consistent primary snapshot for each warehouse rule alongside
 *  `leading` in one primary batch round trip. */
export const scanStockAnomalies = async <LeadingRow>(
  limit: number,
  leading: RowsStatement<LeadingRow>,
): Promise<{
  readonly leading: LeadingRow[];
  readonly stock: SchemaScanReport;
}> => {
  const [
    leadingRows,
    locationRows,
    kitRows,
    danglingAccRows,
    danglingListRows,
    danglingPoolListRows,
    activeUnitAllocRows,
    ...tableSpecRowSets
  ] = await readBatchPrimary([
    leading,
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
    activeUnitAllocationsQuery(),
    ...TABLE_SPECS.map((spec) => spec.query(limit)),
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
    leading: leadingRows,
    stock: {
      anomalies: [
        ...locations.anomalies,
        ...kits.anomalies,
        ...dangling,
        ...tableAnomalies,
        ...overlaps.anomalies,
      ],
      incomplete: [
        ...locations.incomplete,
        ...kits.incomplete,
        ...overlaps.incomplete,
      ],
    },
  };
};
