// effects: pure
/** Warehouse tables: the places that hold stock, and the stock. */

import { sql, sqlName } from "#db/sql.ts";
import { StockLocationStatusSchema } from "#shared/stock/machines.ts";
import {
  STOCK_ITEM_DEFAULTS,
  STOCK_LOCATION_KINDS,
  StockItemKindSchema,
  TrackingModeSchema,
} from "#shared/stock/primitives.ts";
import {
  checked,
  defaulted,
  oneOf,
  rowId,
  text,
  textStartingBlank,
  wholeNumber,
  wholeNumberStartingAtNull,
  wholeNumberStartingAtOne,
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
          )(defaulted(text, "active")),
        ],
        optionalLimit("max_weight_g"),
        optionalLimit("inner_length_mm"),
        optionalLimit("inner_width_mm"),
        optionalLimit("inner_height_mm"),
        optionalLimit("max_volume_cm3"),
        ["revision", wholeNumberStartingAtOne],
      ],
      indexes: [
        plainIndex("idx_stock_locations_parent", "parent_id"),
        uniqueIndex("idx_stock_locations_path", "path_index"),
      ],
    },
  ],
  [
    // One row of stock: one physical unit, or a batch of the same thing.
    // A main item belongs to a listing. An accessory can go without one.
    // `sku` is sealed text, and `sku_index` is its blind index, so no two
    // items share a SKU. A unit has a quantity of 1. `revision` grows with
    // each write, so a write from a stale page is refused.
    "stock_items",
    {
      columns: [
        ["id", rowId],
        [
          "listing_id",
          checked(sql`item_kind <> 'primary' OR listing_id IS NOT NULL`)(
            wholeNumberStartingAtNull,
          ),
        ],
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
            sql`quantity >= 0 AND (tracking_mode <> 'unit' OR quantity = 1)`,
          )(wholeNumberStartingAtOne),
        ],
        optionalLimit("weight_g"),
        optionalLimit("length_mm"),
        optionalLimit("width_mm"),
        optionalLimit("height_mm"),
        ["revision", wholeNumberStartingAtOne],
      ],
      indexes: [
        plainIndex("idx_stock_items_listing", "listing_id"),
        plainIndex("idx_stock_items_location", "location_id"),
        uniqueIndex("idx_stock_items_sku", "sku_index"),
      ],
    },
  ],
]);
