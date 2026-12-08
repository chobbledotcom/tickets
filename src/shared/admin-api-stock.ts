// effects: pure
/** The stock wire shapes: one location row and one item row, and the two
 *  write bodies of each. Each resource also has a route that moves
 *  a row to another status. The resource table and the stock routes read
 *  them from here. */

import * as v from "valibot";
import {
  apiBodyPair,
  fieldViews,
  idRow,
} from "#shared/rest/api-body-fields.ts";
import { apiFieldsOf } from "#shared/rest/field-values.ts";
import {
  StockItemStatusSchema,
  StockLocationStatusSchema,
} from "#shared/stock/machines.ts";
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

/** The write bodies, the feature, and the status route of one stock
 *  resource. `param` names the id of the row in the status route. */
const stockApi = <
  Views extends Parameters<typeof apiBodyPair>[0],
  const Param extends string,
>(
  fieldsOf: Views,
  param: Param,
) => {
  const bodies = apiBodyPair(fieldsOf, UPDATE_READS_REVISION);
  return {
    createBodySchema: bodies.create,
    custom: {
      transition: {
        method: "POST",
        subpath: `:${param}/transition`,
      },
    },
    feature: STOCK_SYSTEM.feature,
    updateBodySchema: bodies.update,
  } as const;
};

export const stockLocationApi = stockApi(views, "locationId");

const itemViews = apiFieldsOf(STOCK_SYSTEM.fields.item);

/** One stock item as the admin API answers with it. An update sends the
 *  `revision` that it read. */
export const StockItemRowSchema = idRow({
  ...fieldViews(itemViews, "create"),
  revision: v.number(),
  status: StockItemStatusSchema,
});

export const stockItemApi = stockApi(itemViews, "itemId");
