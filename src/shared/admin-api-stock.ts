// effects: pure
/** The stock wire shapes: one location row and one item row, and the two
 *  write bodies of each. The module also holds the body that moves a
 *  location to another status. The resource table and the stock routes read
 *  them from here. */

import * as v from "valibot";
import {
  apiBodyPair,
  fieldViews,
  idRow,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import { StockLocationStatusSchema } from "#shared/stock/machines.ts";
import { REVISION_FIELD, RevisionSchema } from "#shared/stock/revision.ts";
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

/** An update names the revision that its caller read. */
const UPDATE_READS_REVISION = {
  updateOnly: { [REVISION_FIELD]: RevisionSchema },
};

const bodies = apiBodyPair(views, UPDATE_READS_REVISION);

/** The write bodies, the feature, and the status route of the resource. */
export const stockLocationApi = {
  createBodySchema: bodies.create,
  custom: {
    transition: { method: "POST", subpath: ":locationId/transition" },
  },
  feature: STOCK_SYSTEM.feature,
  updateBodySchema: bodies.update,
} as const;

const itemViews = apiFieldsOf(STOCK_SYSTEM.fields.item);

/** One stock item as the admin API answers with it. An update sends the
 *  `revision` that it read. */
export const StockItemRowSchema = idRow({
  ...fieldViews(itemViews, "create"),
  revision: v.number(),
});

const itemBodies = apiBodyPair(itemViews, UPDATE_READS_REVISION);

/** The write bodies and the feature of the stock items resource. */
export const stockItemApi = {
  createBodySchema: itemBodies.create,
  feature: STOCK_SYSTEM.feature,
  updateBodySchema: itemBodies.update,
} as const;
