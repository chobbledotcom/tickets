// effects: pure
/** The stock location wire shapes: one location row, its two write bodies,
 *  and the body that moves it to another status. The resource table and the
 *  location routes read them from here. */

import * as v from "valibot";
import {
  apiBodyPair,
  fieldViews,
  idRow,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import {
  StockLocationEventSchema,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

const views = apiFieldsOf(STOCK_SYSTEM.fields.location);

/** One location as the admin API answers with it. `path` is the code of each
 *  location from the top of the tree down to this one. An update sends the
 *  `revision` that it read. */
export const StockLocationRowSchema = idRow({
  ...fieldViews(views, "create"),
  path: v.string(),
  revision: v.number(),
  status: StockLocationStatusSchema,
});

const bodies = apiBodyPair(views, {
  updateOnly: { revision: v.number("revision must be a number") },
});

/** The write bodies, the feature, and the status route of the resource. */
export const stockLocationApi = {
  createBodySchema: bodies.create,
  custom: {
    transition: { method: "POST", subpath: ":locationId/transition" },
  },
  feature: STOCK_SYSTEM.feature,
  updateBodySchema: bodies.update,
} as const;

const REVISION_ERROR = "revision must be a positive whole number";

/** The body that moves a location to another status. */
export const StockLocationTransitionBodySchema = v.object({
  event: v.picklist(
    StockLocationEventSchema.options,
    `event must be one of: ${StockLocationEventSchema.options.join(", ")}`,
  ),
  revision: v.pipe(
    v.number(REVISION_ERROR),
    v.safeInteger(REVISION_ERROR),
    v.minValue(1, REVISION_ERROR),
  ),
});
