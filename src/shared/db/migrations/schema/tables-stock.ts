// effects: pure
/** Warehouse tables: the places that hold stock. */

import { sql, sqlName } from "#db/sql.ts";
import { StockLocationStatusSchema } from "#shared/stock/machines.ts";
import { STOCK_LOCATION_KINDS } from "#shared/stock/primitives.ts";
import {
  checked,
  defaulted,
  oneOf,
  rowId,
  text,
  textStartingBlank,
  wholeNumberStartingAtNull,
  wholeNumberStartingAtOne,
} from "./scalar-columns.ts";
import { declaredTables, plainIndex, uniqueIndex } from "./types.ts";

/** A limit that a location can leave out. A stored limit is never below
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
]);
