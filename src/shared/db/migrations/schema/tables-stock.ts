// effects: pure
/** Warehouse tables: the places that hold stock, and the stock. */

import { sql, sqlLiteral, sqlName } from "#db/sql.ts";
import { StockHoldOutcomeSchema } from "#shared/stock/holds.ts";
import {
  ALLOCATION_CREATE_STATUSES,
  STOCK_ALLOCATION_MACHINE,
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
  StockAllocationStatusSchema,
  StockItemStatusSchema,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_DEFAULTS,
  STOCK_LOCATION_KINDS,
  StockItemKindSchema,
  StockMovementKindSchema,
  TrackingModeSchema,
  UNIT_QUANTITY,
  UNIT_TRACKING_MODE,
} from "#shared/stock/primitives.ts";
import { datedRowColumns } from "./columns.ts";
import {
  checked,
  defaulted,
  oneOf,
  rowId,
  text,
  textStartingAtNull,
  textStartingBlank,
  wholeNumber,
  wholeNumberStartingAtNull,
  wholeNumberStartingAtOne,
  wholeNumberStartingAtZero,
} from "./scalar-columns.ts";
import { declaredTables, plainIndex, uniqueIndex } from "./types.ts";

/** A measure that a row can leave out. A stored measure is never below
 *  zero. Weights are in grams, lengths in millimetres, and volumes in cubic
 *  centimetres. */
const optionalLimit = <const Name extends string>(name: Name) =>
  [
    name,
    checked(sql`${sqlName(name)} IS NULL OR ${sqlName(name)} >= 0`)(
      wholeNumberStartingAtNull,
    ),
  ] as const;

/* jscpd:ignore-start -- static table schema data, not code */
export const stockTables = declaredTables([
  [
    // One place that holds stock: a site, a shelf, a bin, or a vehicle. A
    // location sits inside at most one other location. `path` is the code of
    // each location from the top of the tree down to this one, as sealed
    // text. `path_index` is its blind index, so no two locations share a
    // path. `revision` grows with each write, so a write from a stale page
    // is refused.
    "stock_locations",
    {
      columns: [
        ["id", rowId],
        [
          "parent_id",
          checked(sql`parent_id IS NULL OR parent_id <> id`)(
            wholeNumberStartingAtNull,
          ),
        ],
        ["kind", oneOf("kind", STOCK_LOCATION_KINDS)(text)],
        ["path", text],
        ["path_index", text],
        ["name", text],
        ["notes", textStartingBlank],
        [
          "status",
          oneOf(
            "status",
            StockLocationStatusSchema.options,
          )(defaulted(text, STOCK_LOCATION_MACHINE.start)),
        ],
        optionalLimit("max_weight_g"),
        optionalLimit("inner_length_mm"),
        optionalLimit("inner_width_mm"),
        optionalLimit("inner_height_mm"),
        optionalLimit("max_volume_cm3"),
        ["revision", wholeNumberStartingAtOne],
        ["scan_token", textStartingBlank],
        ["scan_token_index", textStartingBlank],
      ],
      indexes: [
        plainIndex("idx_stock_locations_parent", "parent_id"),
        uniqueIndex("idx_stock_locations_path", "path_index"),
        {
          ...uniqueIndex("idx_stock_locations_scan_token", "scan_token_index"),
          where: sql`scan_token_index <> ''`,
        },
      ],
    },
  ],
  [
    "stock_pools",
    {
      columns: [
        ["id", rowId],
        ["name", text],
        ["name_index", text],
      ],
      indexes: [uniqueIndex("idx_stock_pools_name", "name_index")],
    },
  ],
  [
    // One row of stock: one physical unit, or a batch of the same thing.
    // `sku` is sealed text, and `sku_index` is its blind index, so no two
    // items share a SKU. A unit has a quantity of 1. `status` says where the
    // item is in its life. `revision` grows with each write, so a write from
    // a stale page is refused.
    "stock_items",
    {
      columns: [
        ["id", rowId],
        ["location_id", wholeNumber],
        [
          "item_kind",
          oneOf(
            "item_kind",
            StockItemKindSchema.options,
          )(defaulted(text, STOCK_ITEM_DEFAULTS.itemKind)),
        ],
        [
          "tracking_mode",
          oneOf(
            "tracking_mode",
            TrackingModeSchema.options,
          )(defaulted(text, STOCK_ITEM_DEFAULTS.trackingMode)),
        ],
        ["sku", text],
        ["sku_index", text],
        ["name", text],
        ["description", textStartingBlank],
        [
          "quantity",
          checked(
            sql`quantity >= 0 AND (tracking_mode <> ${sqlLiteral(UNIT_TRACKING_MODE)} OR quantity = ${sqlLiteral(UNIT_QUANTITY)})`,
          )(defaulted(wholeNumber, STOCK_ITEM_DEFAULTS.quantity)),
        ],
        optionalLimit("weight_g"),
        optionalLimit("length_mm"),
        optionalLimit("width_mm"),
        optionalLimit("height_mm"),
        [
          "status",
          oneOf(
            "status",
            StockItemStatusSchema.options,
          )(defaulted(text, STOCK_ITEM_MACHINE.start)),
        ],
        ["revision", wholeNumberStartingAtOne],
        ["scan_token", textStartingBlank],
        ["scan_token_index", textStartingBlank],
        ["pool_id", wholeNumberStartingAtNull],
      ],
      indexes: [
        plainIndex("idx_stock_items_location", "location_id"),
        plainIndex("idx_stock_items_pool", "pool_id"),
        uniqueIndex("idx_stock_items_sku", "sku_index"),
        {
          ...uniqueIndex("idx_stock_items_scan_token", "scan_token_index"),
          where: sql`scan_token_index <> ''`,
        },
      ],
    },
  ],
  [
    // The history of one stock item. A row records the arrival of the item,
    // one change of its status, or one move to another location. An arrival
    // holds only its destination, or none for an older row. A status change
    // holds no location. No write changes a row. The rows of an item leave
    // with the item.
    "stock_movements",
    {
      columns: [
        ...datedRowColumns,
        ["stock_item_id", wholeNumber],
        ["kind", oneOf("kind", StockMovementKindSchema.options)(text)],
        [
          "from_status",
          oneOf(
            "from_status",
            StockItemStatusSchema.options,
          )(textStartingAtNull),
        ],
        ["to_status", oneOf("to_status", StockItemStatusSchema.options)(text)],
        ["from_location_id", wholeNumberStartingAtNull],
        [
          "to_location_id",
          checked(
            sql`(kind = 'receive' AND from_status IS NULL AND from_location_id IS NULL) OR (kind = 'status_change' AND from_status IS NOT NULL AND from_status <> to_status AND from_location_id IS NULL AND to_location_id IS NULL) OR (kind = 'move' AND from_status IS NOT NULL AND from_status = to_status AND from_location_id IS NOT NULL AND to_location_id IS NOT NULL AND from_location_id <> to_location_id)`,
          )(wholeNumberStartingAtNull),
        ],
        ["idempotency_key", textStartingAtNull],
      ],
      indexes: [
        plainIndex("idx_stock_movements_item", "stock_item_id"),
        {
          ...uniqueIndex("idx_stock_movements_idempotency", "idempotency_key"),
          where: sql`idempotency_key IS NOT NULL`,
        },
      ],
    },
  ],
  [
    // One link in the kit graph: `accessory_item_id` is an accessory of
    // `parent_item_id`. One item can link to many parents, and kits can nest
    // without cycles. `quantity_required` is how many units the parent needs.
    // At most one link per accessory holds `packed_inside_parent = 1`.
    "stock_item_accessories",
    {
      columns: [
        ["parent_item_id", wholeNumber],
        [
          "accessory_item_id",
          checked(sql`accessory_item_id <> parent_item_id`)(wholeNumber),
        ],
        [
          "quantity_required",
          checked(sql`quantity_required >= 1`)(wholeNumberStartingAtOne),
        ],
        [
          "packed_inside_parent",
          checked(sql`packed_inside_parent IN (0, 1)`)(
            wholeNumberStartingAtZero,
          ),
        ],
        [
          "required_in_kit",
          checked(sql`required_in_kit IN (0, 1)`)(wholeNumberStartingAtZero),
        ],
      ],
      indexes: [
        uniqueIndex(
          "idx_stock_item_accessories_pair",
          "parent_item_id",
          "accessory_item_id",
        ),
        plainIndex("idx_stock_item_accessories_accessory", "accessory_item_id"),
        {
          ...uniqueIndex(
            "idx_stock_item_accessories_packed",
            "accessory_item_id",
          ),
          where: sql`packed_inside_parent = 1`,
        },
      ],
    },
  ],
  [
    // One link between a stock item and a listing that it fulfills. One item
    // can fulfill many listings, and one listing can draw from many items.
    // `quantity_required` is how many units one booking of the listing needs.
    "stock_item_listings",
    {
      columns: [
        ["stock_item_id", wholeNumber],
        ["listing_id", wholeNumber],
        [
          "quantity_required",
          checked(sql`quantity_required >= 1`)(wholeNumberStartingAtOne),
        ],
      ],
      indexes: [
        uniqueIndex(
          "idx_stock_item_listings_pair",
          "stock_item_id",
          "listing_id",
        ),
        plainIndex("idx_stock_item_listings_listing", "listing_id"),
      ],
    },
  ],
  [
    // One link between a stock pool and a listing that it fulfills. One pool
    // can fulfill many listings, and one listing can draw from many pools.
    // `quantity_required` is how many units one booking of the listing needs.
    "stock_pool_listings",
    {
      columns: [
        ["pool_id", wholeNumber],
        ["listing_id", wholeNumber],
        [
          "quantity_required",
          checked(sql`quantity_required >= 1`)(wholeNumberStartingAtOne),
        ],
      ],
      indexes: [
        uniqueIndex("idx_stock_pool_listings_pair", "pool_id", "listing_id"),
        plainIndex("idx_stock_pool_listings_listing", "listing_id"),
      ],
    },
  ],
  [
    // One concrete assignment of a stock item to a customer booking line.
    // Active rows hold `reserved` or `checked_out`. Terminal rows hold
    // `returned`, `cancelled`, or `lost`. `revision` grows with each status
    // change so a stale page or retry is refused.
    "stock_allocations",
    {
      columns: [
        ...datedRowColumns,
        ["stock_item_id", wholeNumber],
        ["listing_attendee_id", wholeNumber],
        ["quantity", checked(sql`quantity >= 1`)(wholeNumberStartingAtOne)],
        [
          "initial_status",
          oneOf(
            "initial_status",
            ALLOCATION_CREATE_STATUSES,
          )(defaulted(text, STOCK_ALLOCATION_MACHINE.start)),
        ],
        [
          "status",
          oneOf(
            "status",
            StockAllocationStatusSchema.options,
          )(defaulted(text, STOCK_ALLOCATION_MACHINE.start)),
        ],
        ["revision", wholeNumberStartingAtOne],
        ["updated_at", text],
        ["idempotency_key", textStartingAtNull],
      ],
      indexes: [
        plainIndex("idx_stock_allocations_item", "stock_item_id", "status"),
        plainIndex(
          "idx_stock_allocations_booking",
          "listing_attendee_id",
          "status",
        ),
        {
          ...plainIndex(
            "idx_stock_allocations_active",
            "status",
            "stock_item_id",
          ),
          where: sql`status IN ('reserved', 'checked_out')`,
        },
        {
          ...uniqueIndex(
            "idx_stock_allocations_idempotency",
            "idempotency_key",
          ),
          where: sql`idempotency_key IS NOT NULL`,
        },
      ],
    },
  ],
  [
    // A retry must match the original item revision, even after a release
    // changes the hold revision.
    "stock_holds",
    {
      columns: [
        ["id", rowId],
        ["stock_item_id", wholeNumber],
        ["item_revision", wholeNumber],
        ["held_for", text],
        ["quantity", checked(sql`quantity >= 1`)(wholeNumber)],
        ["first_day", text],
        ["last_day", checked(sql`last_day >= first_day`)(text)],
        ["revision", wholeNumberStartingAtOne],
        ["idempotency_key", text],
        ["outcome", oneOf("outcome", StockHoldOutcomeSchema.options)(text)],
        [
          "allocation_id",
          checked(sql`(outcome = 'transferred') = (allocation_id IS NOT NULL)`)(
            wholeNumberStartingAtNull,
          ),
        ],
      ],
      indexes: [
        plainIndex(
          "idx_stock_holds_item_days",
          "stock_item_id",
          "outcome",
          "last_day",
          "first_day",
        ),
        {
          ...plainIndex("idx_stock_holds_open", "last_day"),
          where: sql`outcome = 'open'`,
        },
        uniqueIndex("idx_stock_holds_idempotency", "idempotency_key"),
        uniqueIndex("idx_stock_holds_allocation", "allocation_id"),
      ],
    },
  ],
]);
/* jscpd:ignore-end */
