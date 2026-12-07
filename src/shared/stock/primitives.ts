// effects: pure
/** The fixed words and limits of warehouse stock. */

import * as v from "valibot";

/** The largest length of one side: 100 m. The volume of a box with three such
 *  sides is 10^15 mm³, which a JavaScript whole number holds exactly. */
export const MAX_DIMENSION_MM = 100_000;

/** The largest weight: 1,000 tonnes. */
export const MAX_WEIGHT_G = 1_000_000_000;

/** The kinds of place that hold stock, from the largest to the smallest. */
export const STOCK_LOCATION_KINDS = [
  "site",
  "zone",
  "vehicle",
  "aisle",
  "rack",
  "shelf",
  "bin",
] as const;

export const StockLocationKindSchema = v.picklist(STOCK_LOCATION_KINDS);
export type StockLocationKind = v.InferOutput<typeof StockLocationKindSchema>;

/** The rank of each kind. A location sits only inside a location of a lower
 *  rank, so a warehouse can leave levels out but cannot nest them backwards.
 *  The ranks also limit the depth of the tree to six. */
export const STOCK_LOCATION_RANK: Readonly<Record<StockLocationKind, number>> =
  {
    aisle: 2,
    bin: 5,
    rack: 3,
    shelf: 4,
    site: 0,
    vehicle: 1,
    zone: 1,
  };

/** The words that the `status` column of a location can hold. */
export const StockLocationStatusSchema = v.picklist([
  "active",
  "full",
  "quarantine",
  "maintenance",
  "retired",
]);
export type StockLocationStatus = v.InferOutput<
  typeof StockLocationStatusSchema
>;
